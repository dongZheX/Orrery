#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <Speech/Speech.h>
#import <string.h>
#import <math.h>

static AVAudioRecorder *g_recorder = nil;
static NSString *g_wav_path = nil;
static NSString *g_recorder_lock = @"orrery_mic_lock";

static void write_cstr(char *buf, size_t len, NSString *text) {
    if (!buf || len == 0) return;
    if (!text) {
        buf[0] = '\0';
        return;
    }
    const char *utf8 = [text UTF8String];
    if (!utf8) {
        buf[0] = '\0';
        return;
    }
    strlcpy(buf, utf8, len);
}

// Returns: 0 = notDetermined, 1 = restricted, 2 = denied, 3 = authorized
int orrery_mic_auth_status(void) {
    @autoreleasepool {
        AVAuthorizationStatus st = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
        switch (st) {
            case AVAuthorizationStatusAuthorized: return 3;
            case AVAuthorizationStatusDenied: return 2;
            case AVAuthorizationStatusRestricted: return 1;
            default: return 0;
        }
    }
}

// Returns: 0 = notDetermined, 1 = denied, 2 = restricted, 3 = authorized
int orrery_speech_auth_status(void) {
    @autoreleasepool {
        SFSpeechRecognizerAuthorizationStatus st = [SFSpeechRecognizer authorizationStatus];
        switch (st) {
            case SFSpeechRecognizerAuthorizationStatusAuthorized: return 3;
            case SFSpeechRecognizerAuthorizationStatusRestricted: return 2;
            case SFSpeechRecognizerAuthorizationStatusDenied: return 1;
            default: return 0;
        }
    }
}

// Starts native macOS 16kHz 16-bit mono PCM WAV recording to `wav_path`.
// Returns 0 on success, non-zero on error (details written to err_buf).
int orrery_mic_start(const char *wav_path, char *err_buf, size_t err_len) {
    @autoreleasepool {
        if (!wav_path || wav_path[0] == '\0') {
            write_cstr(err_buf, err_len, @"录音路径无效");
            return -1;
        }

        // Request macOS Microphone permission natively if not yet determined
        AVAuthorizationStatus st = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
        if (st == AVAuthorizationStatusNotDetermined) {
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            __block BOOL granted = NO;
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL ok) {
                granted = ok;
                dispatch_semaphore_signal(sem);
            }];
            dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(20 * NSEC_PER_SEC)));
            if (!granted) {
                write_cstr(err_buf, err_len, @"未授予麦克风权限，请在「系统设置 → 隐私与安全性 → 麦克风」中勾选 Orrery");
                return -2;
            }
        } else if (st != AVAuthorizationStatusAuthorized) {
            write_cstr(err_buf, err_len, @"未授予麦克风权限，请在「系统设置 → 隐私与安全性 → 麦克风」中勾选 Orrery");
            return -2;
        }

        @synchronized (g_recorder_lock) {
            if (g_recorder != nil) {
                [g_recorder stop];
                g_recorder = nil;
            }

            NSString *path = [NSString stringWithUTF8String:wav_path];
            NSURL *url = [NSURL fileURLWithPath:path];

            NSDictionary *settings = @{
                AVFormatIDKey: @(kAudioFormatLinearPCM),
                AVSampleRateKey: @(16000.0),
                AVNumberOfChannelsKey: @(1),
                AVLinearPCMBitDepthKey: @(16),
                AVLinearPCMIsFloatKey: @(NO),
                AVLinearPCMIsBigEndianKey: @(NO),
            };

            NSError *err = nil;
            AVAudioRecorder *rec = [[AVAudioRecorder alloc] initWithURL:url settings:settings error:&err];
            if (!rec || err) {
                NSString *msg = err ? [NSString stringWithFormat:@"初始化麦克风录音失败: %@", err.localizedDescription] : @"初始化麦克风录音失败";
                write_cstr(err_buf, err_len, msg);
                return -3;
            }

            rec.meteringEnabled = YES;
            if (![rec prepareToRecord]) {
                write_cstr(err_buf, err_len, @"无法准备麦克风设备，请检查系统音频输入设备");
                return -4;
            }
            if (![rec record]) {
                write_cstr(err_buf, err_len, @"无法启动麦克风录音，请检查麦克风是否被占用或未授权");
                return -5;
            }

            g_recorder = rec;
            g_wav_path = path;
        }
        write_cstr(err_buf, err_len, @"");
        return 0;
    }
}

// Returns normalized live audio level 0.0..1.0 while recording, or -1.0 if not recording.
float orrery_mic_level(void) {
    @autoreleasepool {
        @synchronized (g_recorder_lock) {
            if (!g_recorder || !g_recorder.isRecording) {
                return -1.0f;
            }
            [g_recorder updateMeters];
            float db = [g_recorder averagePowerForChannel:0];
            if (db <= -60.0f) return 0.0f;
            if (db >= -4.0f) return 1.0f;
            return (db + 60.0f) / 56.0f;
        }
    }
}

// Stops recording and flushes the WAV file. Returns 0 on success.
int orrery_mic_stop(void) {
    @autoreleasepool {
        @synchronized (g_recorder_lock) {
            if (!g_recorder) {
                return -1;
            }
            [g_recorder stop];
            g_recorder = nil;
            return 0;
        }
    }
}

// Cancels recording and deletes temporary WAV file.
void orrery_mic_cancel(void) {
    @autoreleasepool {
        @synchronized (g_recorder_lock) {
            if (g_recorder) {
                [g_recorder stop];
                [g_recorder deleteRecording];
                g_recorder = nil;
            }
            g_wav_path = nil;
        }
    }
}

// In-process macOS Speech.framework transcription (attributes TCC cleanly to Orrery.app,
// avoiding the /usr/bin/swift child-process TCC crash).
// Returns 0 on success (text in out_buf), non-zero on error (reason in err_buf).
int orrery_speech_transcribe(
    const char *wav_path,
    const char *locale_id,
    char *out_buf,
    size_t out_len,
    char *err_buf,
    size_t err_len
) {
    @autoreleasepool {
        write_cstr(out_buf, out_len, @"");
        write_cstr(err_buf, err_len, @"");
        if (!wav_path || wav_path[0] == '\0') {
            write_cstr(err_buf, err_len, @"音频文件路径为空");
            return -1;
        }

        SFSpeechRecognizerAuthorizationStatus st = [SFSpeechRecognizer authorizationStatus];
        if (st == SFSpeechRecognizerAuthorizationStatusNotDetermined) {
            dispatch_semaphore_t semAuth = dispatch_semaphore_create(0);
            __block SFSpeechRecognizerAuthorizationStatus resolved = SFSpeechRecognizerAuthorizationStatusDenied;
            [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
                resolved = status;
                dispatch_semaphore_signal(semAuth);
            }];
            dispatch_semaphore_wait(semAuth, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(20 * NSEC_PER_SEC)));
            st = resolved;
        }

        if (st != SFSpeechRecognizerAuthorizationStatusAuthorized) {
            write_cstr(err_buf, err_len, @"请在「系统设置 → 隐私与安全性 → 语音识别」中勾选 Orrery");
            return -2;
        }

        NSString *locStr = (locale_id && locale_id[0] != '\0') ? [NSString stringWithUTF8String:locale_id] : @"zh-CN";
        NSLocale *loc = [NSLocale localeWithLocaleIdentifier:locStr];
        SFSpeechRecognizer *recognizer = [[SFSpeechRecognizer alloc] initWithLocale:loc];
        if (!recognizer) {
            recognizer = [[SFSpeechRecognizer alloc] init];
        }
        if (!recognizer || !recognizer.isAvailable) {
            write_cstr(err_buf, err_len, @"macOS 语音识别服务当前不可用");
            return -3;
        }

        NSURL *audioURL = [NSURL fileURLWithPath:[NSString stringWithUTF8String:wav_path]];
        SFSpeechURLRecognitionRequest *req = [[SFSpeechURLRecognitionRequest alloc] initWithURL:audioURL];
        req.shouldReportPartialResults = NO;
        if (recognizer.supportsOnDeviceRecognition) {
            req.requiresOnDeviceRecognition = NO;
        }

        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        __block NSString *finalText = @"";
        __block NSString *finalErr = nil;

        SFSpeechRecognitionTask *task = [recognizer recognitionTaskWithRequest:req resultHandler:^(SFSpeechRecognitionResult * _Nullable result, NSError * _Nullable error) {
            if (result) {
                NSString *txt = result.bestTranscription.formattedString;
                if (txt.length > 0) {
                    finalText = txt;
                }
                if (result.isFinal) {
                    dispatch_semaphore_signal(sem);
                }
            }
            if (error) {
                finalErr = error.localizedDescription;
                dispatch_semaphore_signal(sem);
            }
        }];

        long timedOut = dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(25 * NSEC_PER_SEC)));
        [task cancel];

        if (finalText.length > 0) {
            write_cstr(out_buf, out_len, finalText);
            return 0;
        }
        if (timedOut != 0) {
            write_cstr(err_buf, err_len, @"macOS 语音识别超时");
            return -4;
        }
        if (finalErr) {
            write_cstr(err_buf, err_len, finalErr);
            return -5;
        }
        write_cstr(out_buf, out_len, @"");
        return 0;
    }
}
