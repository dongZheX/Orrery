#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import <Security/Security.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <math.h>
#import <stdlib.h>
#import <string.h>

static volatile int g_sck_verified_ok = 0;

static void sck_write_err(char *buf, size_t len, NSString *msg) {
    if (!buf || len == 0) return;
    if (!msg) {
        buf[0] = '\0';
        return;
    }
    const char *utf8 = [msg UTF8String];
    if (!utf8) {
        buf[0] = '\0';
        return;
    }
    strlcpy(buf, utf8, len);
}

static void draw_label_pill(NSString *text, CGFloat x, CGFloat y, NSColor *bgColor, CGFloat fontSize) {
    NSFont *font = [NSFont monospacedSystemFontOfSize:fontSize weight:NSFontWeightBold];
    NSDictionary *attrs = @{
        NSFontAttributeName: font,
        NSForegroundColorAttributeName: [NSColor whiteColor],
    };
    NSSize sz = [text sizeWithAttributes:attrs];
    CGRect pill = CGRectMake(x, y, sz.width + 6.0, sz.height + 2.0);
    [bgColor setFill];
    NSBezierPath *path = [NSBezierPath bezierPathWithRoundedRect:pill xRadius:3.0 yRadius:3.0];
    [path fill];
    [text drawAtPoint:NSMakePoint(x + 3.0, y + 1.0) withAttributes:attrs];
}

// Renders a clean 1:1 logical coordinate ruler + translucent grid (for precise visual grounding
// without needing AX trees) and an optional bright red crosshair at the exact last click point.
static CGImageRef create_annotated_image(
    CGImageRef src,
    double origin_x,
    double origin_y,
    int grid_step,
    double click_x,
    double click_y
) {
    if (!src) return NULL;
    if (grid_step <= 0 && (click_x < 0.0 || click_y < 0.0)) {
        return CGImageRetain(src);
    }

    size_t w = CGImageGetWidth(src);
    size_t h = CGImageGetHeight(src);
    if (w == 0 || h == 0) {
        return CGImageRetain(src);
    }

    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!cs) return CGImageRetain(src);
    CGContextRef ctx = CGBitmapContextCreate(
        NULL,
        w,
        h,
        8,
        w * 4,
        cs,
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big
    );
    CGColorSpaceRelease(cs);
    if (!ctx) return CGImageRetain(src);

    // Draw original image upright in standard CG coordinates (origin bottom-left)
    CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)w, (CGFloat)h), src);

    // Flip coordinate system to top-left origin so drawing matches macOS window-local coords 1:1
    CGContextSaveGState(ctx);
    CGContextTranslateCTM(ctx, 0.0, (CGFloat)h);
    CGContextScaleCTM(ctx, 1.0, -1.0);

    NSGraphicsContext *nsCtx = [NSGraphicsContext graphicsContextWithCGContext:ctx flipped:YES];
    [NSGraphicsContext saveGraphicsState];
    [NSGraphicsContext setCurrentContext:nsCtx];

    if (grid_step > 0) {
        double step = (double)grid_step;
        double startX = ceil(origin_x / step) * step;
        double startY = ceil(origin_y / step) * step;
        double endX = origin_x + (double)w;
        double endY = origin_y + (double)h;

        NSColor *lineColor = [NSColor colorWithSRGBRed:0.92 green:0.26 blue:0.20 alpha:0.24];
        NSColor *edgePillBg = [NSColor colorWithSRGBRed:0.08 green:0.10 blue:0.14 alpha:0.80];
        NSColor *midPillBg = [NSColor colorWithSRGBRed:0.08 green:0.10 blue:0.14 alpha:0.42];

        [lineColor setStroke];
        NSBezierPath *gridPath = [NSBezierPath bezierPath];
        [gridPath setLineWidth:1.0];

        for (double gx = startX; gx < endX; gx += step) {
            CGFloat px = (CGFloat)(gx - origin_x) + 0.5;
            if (px <= 0.5 || px >= (CGFloat)w - 0.5) continue;
            [gridPath moveToPoint:NSMakePoint(px, 0.0)];
            [gridPath lineToPoint:NSMakePoint(px, (CGFloat)h)];
        }
        for (double gy = startY; gy < endY; gy += step) {
            CGFloat py = (CGFloat)(gy - origin_y) + 0.5;
            if (py <= 0.5 || py >= (CGFloat)h - 0.5) continue;
            [gridPath moveToPoint:NSMakePoint(0.0, py)];
            [gridPath lineToPoint:NSMakePoint((CGFloat)w, py)];
        }
        [gridPath stroke];

        // Top ruler tick labels (X coordinates)
        for (double gx = startX; gx < endX; gx += step) {
            CGFloat px = (CGFloat)(gx - origin_x);
            if (px < 18.0 || px > (CGFloat)w - 34.0) continue;
            NSString *lbl = [NSString stringWithFormat:@"%.0f", gx];
            draw_label_pill(lbl, px + 2.0, 2.0, edgePillBg, 9.5);
        }

        // Left ruler tick labels (Y coordinates)
        for (double gy = startY; gy < endY; gy += step) {
            CGFloat py = (CGFloat)(gy - origin_y);
            if (py < 18.0 || py > (CGFloat)h - 18.0) continue;
            NSString *lbl = [NSString stringWithFormat:@"%.0f", gy];
            draw_label_pill(lbl, 2.0, py + 2.0, edgePillBg, 9.5);
        }

        // Subtle interior (x,y) intersection anchors every 2*step so models read mid-window points accurately
        double majorStep = step * 2.0;
        double mStartX = ceil((origin_x + step) / majorStep) * majorStep;
        double mStartY = ceil((origin_y + step) / majorStep) * majorStep;
        for (double gx = mStartX; gx < endX - 64.0; gx += majorStep) {
            CGFloat px = (CGFloat)(gx - origin_x);
            if (px < 56.0) continue;
            for (double gy = mStartY; gy < endY - 26.0; gy += majorStep) {
                CGFloat py = (CGFloat)(gy - origin_y);
                if (py < 30.0) continue;
                NSString *tag = [NSString stringWithFormat:@"%.0f,%.0f", gx, gy];
                draw_label_pill(tag, px + 3.0, py + 3.0, midPillBg, 7.5);
            }
        }
    }

    // Draw high-contrast target crosshair at the exact last click point so the model visually verifies hit accuracy
    if (click_x >= 0.0 && click_y >= 0.0) {
        CGFloat lx = (CGFloat)(click_x - origin_x);
        CGFloat ly = (CGFloat)(click_y - origin_y);
        if (lx >= -12.0 && lx <= (CGFloat)w + 12.0 && ly >= -12.0 && ly <= (CGFloat)h + 12.0) {
            // Outer white halo
            [[NSColor whiteColor] setStroke];
            NSBezierPath *halo = [NSBezierPath bezierPathWithOvalInRect:CGRectMake(lx - 11.0, ly - 11.0, 22.0, 22.0)];
            [halo setLineWidth:3.5];
            [halo stroke];

            // Bright crimson ring & crosshair lines
            NSColor *crimson = [NSColor colorWithSRGBRed:0.95 green:0.15 blue:0.15 alpha:0.98];
            [crimson setStroke];
            [crimson setFill];
            NSBezierPath *ring = [NSBezierPath bezierPathWithOvalInRect:CGRectMake(lx - 10.0, ly - 10.0, 20.0, 20.0)];
            [ring setLineWidth:2.0];
            [ring stroke];

            NSBezierPath *cross = [NSBezierPath bezierPath];
            [cross setLineWidth:1.8];
            [cross moveToPoint:NSMakePoint(lx - 16.0, ly)];
            [cross lineToPoint:NSMakePoint(lx + 16.0, ly)];
            [cross moveToPoint:NSMakePoint(lx, ly - 16.0)];
            [cross lineToPoint:NSMakePoint(lx, ly + 16.0)];
            [cross stroke];

            NSBezierPath *dot = [NSBezierPath bezierPathWithOvalInRect:CGRectMake(lx - 2.5, ly - 2.5, 5.0, 5.0)];
            [dot fill];

            NSString *clickLbl = [NSString stringWithFormat:@"⊕%.0f,%.0f", click_x, click_y];
            CGFloat tagX = (lx + 14.0 + 68.0 < (CGFloat)w) ? (lx + 14.0) : MAX(4.0, lx - 78.0);
            CGFloat tagY = (ly - 18.0 > 4.0) ? (ly - 18.0) : MIN((CGFloat)h - 18.0, ly + 14.0);
            draw_label_pill(clickLbl, tagX, tagY, crimson, 9.5);
        }
    }

    [NSGraphicsContext restoreGraphicsState];
    CGContextRestoreGState(ctx);

    CGImageRef outImg = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    return outImg ?: CGImageRetain(src);
}

static int encode_cgimage_png(CGImageRef img, uint8_t **out_ptr, size_t *out_len, char *err_buf, size_t err_len) {
    if (!img || !out_ptr || !out_len) {
        sck_write_err(err_buf, err_len, @"空的图像句柄");
        return -5;
    }
    NSMutableData *pngData = [NSMutableData data];
    CGImageDestinationRef dest = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)pngData,
        (__bridge CFStringRef)UTTypePNG.identifier,
        1,
        NULL
    );
    if (!dest) {
        sck_write_err(err_buf, err_len, @"创建 PNG 编码器失败");
        return -6;
    }
    CGImageDestinationAddImage(dest, img, NULL);
    bool ok = CGImageDestinationFinalize(dest);
    CFRelease(dest);
    if (!ok || pngData.length == 0) {
        sck_write_err(err_buf, err_len, @"PNG 编码失败或结果为空");
        return -7;
    }
    size_t len = (size_t)pngData.length;
    uint8_t *buf = (uint8_t *)malloc(len);
    if (!buf) {
        sck_write_err(err_buf, err_len, @"分配图像内存失败");
        return -8;
    }
    memcpy(buf, pngData.bytes, len);
    *out_ptr = buf;
    *out_len = len;
    return 0;
}

int32_t orrery_frontmost_pid(void) {
    @autoreleasepool {
        NSRunningApplication *app = [[NSWorkspace sharedWorkspace] frontmostApplication];
        return app ? (int32_t)app.processIdentifier : 0;
    }
}

int orrery_activate_pid(int32_t pid) {
    @autoreleasepool {
        if (pid <= 0) return -1;
        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:(pid_t)pid];
        if (!app) return -2;
        if (app.isHidden) {
            [app unhide];
        }
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        BOOL ok = [app activateWithOptions:NSApplicationActivateIgnoringOtherApps];
#pragma clang diagnostic pop
        return ok ? 0 : -3;
    }
}

int orrery_hide_pid(int32_t pid) {
    @autoreleasepool {
        if (pid <= 0) return -1;
        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:(pid_t)pid];
        if (!app) return -2;
        BOOL ok = [app hide];
        return ok ? 0 : -3;
    }
}

// DSH-style AppKit hit-test: returns the exact CGWindowID that will receive a mouse click
// at Quartz top-left coordinates (quartz_x, quartz_y). Automatically ignores transparent
// regions, click-through overlays (AI Cursor), and invisible Dock/Control Center layers
// across all macOS languages. Returns 0 when NSApp is not running (e.g. headless CLI tests).
int64_t orrery_window_number_at_point(double quartz_x, double quartz_y) {
    @autoreleasepool {
        if (!NSApp || ![NSApp isRunning]) {
            return 0;
        }
        CGFloat mainH = CGDisplayBounds(CGMainDisplayID()).size.height;
        NSPoint akPt = NSMakePoint((CGFloat)quartz_x, mainH - (CGFloat)quartz_y);
        __block NSInteger wn = 0;
        if ([NSThread isMainThread]) {
            wn = [NSWindow windowNumberAtPoint:akPt belowWindowWithWindowNumber:0];
        } else {
            dispatch_sync(dispatch_get_main_queue(), ^{
                wn = [NSWindow windowNumberAtPoint:akPt belowWindowWithWindowNumber:0];
            });
        }
        return (int64_t)wn;
    }
}

static int run_on_main_if_running(int (^block)(void)) {
    if ([NSThread isMainThread] || !NSApp || ![NSApp isRunning]) {
        return block();
    }
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block int result = 0;
    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            result = block();
        }
        dispatch_semaphore_signal(sem);
    });
    dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC)));
    return result;
}

int orrery_sck_request_permission(void) {
    @autoreleasepool {
        return run_on_main_if_running(^int {
            return CGRequestScreenCaptureAccess() ? 1 : 0;
        });
    }
}

int orrery_request_input_monitoring_prompt(void) {
    @autoreleasepool {
        return run_on_main_if_running(^int {
            return CGRequestListenEventAccess() ? 1 : 0;
        });
    }
}

int orrery_sck_is_verified_ok(void) {
    return g_sck_verified_ok ? 1 : 0;
}

// Live ScreenCaptureKit probe (only called on explicit user "刷新" click so we bypass
// macOS's stale per-process CGPreflightScreenCaptureAccess cache when possible).
int orrery_sck_probe_live(void) {
    @autoreleasepool {
        (void)CGMainDisplayID();
        if (CGPreflightScreenCaptureAccess()) {
            g_sck_verified_ok = 1;
            return 1;
        }
        if (@available(macOS 14.0, *)) {
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            __block int ok = 0;
            [SCShareableContent getShareableContentExcludingDesktopWindows:YES
                                                       onScreenWindowsOnly:YES
                                                         completionHandler:^(SCShareableContent * _Nullable content, NSError * _Nullable error) {
                if (!error && content && content.displays.count > 0) {
                    ok = 1;
                }
                dispatch_semaphore_signal(sem);
            }];
            dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC)));
            g_sck_verified_ok = ok ? 1 : 0;
            return ok;
        }
        g_sck_verified_ok = 0;
        return 0;
    }
}

int orrery_request_accessibility_prompt(void) {
    @autoreleasepool {
        return run_on_main_if_running(^int {
            NSDictionary *opts = @{ (__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES };
            return AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)opts) ? 1 : 0;
        });
    }
}

// Inspects the running process's code signature via Security.framework so Orrery can detect
// ad-hoc builds (whose CDHash changes every rebuild and breaks existing macOS TCC rows)
// and report the exact .app bundle identifier & path.
void orrery_codesign_info(
    int *out_is_adhoc,
    int *out_is_app_bundle,
    char *bundle_id_buf,
    size_t bundle_id_len,
    char *app_path_buf,
    size_t app_path_len
) {
    @autoreleasepool {
        int is_adhoc = 1;
        int is_app_bundle = 0;
        NSString *bundleId = @"";
        NSString *appPath = @"";

        NSBundle *mainBundle = [NSBundle mainBundle];
        if (mainBundle) {
            if (mainBundle.bundlePath) {
                appPath = mainBundle.bundlePath;
                if ([appPath hasSuffix:@".app"]) {
                    is_app_bundle = 1;
                }
            }
            if (is_app_bundle && mainBundle.bundleIdentifier) {
                bundleId = mainBundle.bundleIdentifier;
            }
        }

        SecCodeRef selfCode = NULL;
        if (SecCodeCopySelf(kSecCSDefaultFlags, &selfCode) == errSecSuccess && selfCode) {
            CFDictionaryRef infoRef = NULL;
            if (SecCodeCopySigningInformation(selfCode, kSecCSSigningInformation, &infoRef) == errSecSuccess && infoRef) {
                NSDictionary *info = (__bridge NSDictionary *)infoRef;
                NSNumber *flagsNum = info[(__bridge NSString *)kSecCodeInfoFlags];
                uint32_t flags = flagsNum ? [flagsNum unsignedIntValue] : 0;
                NSArray *certs = info[(__bridge NSString *)kSecCodeInfoCertificates];
                BOOL hasCert = (certs != nil && certs.count > 0);
                BOOL adhocFlag = (flags & kSecCodeSignatureAdhoc) != 0;
                is_adhoc = (adhocFlag || !hasCert) ? 1 : 0;
                if (is_app_bundle && bundleId.length == 0) {
                    NSString *ident = info[(__bridge NSString *)kSecCodeInfoIdentifier];
                    if (ident) {
                        bundleId = ident;
                    }
                }
                CFRelease(infoRef);
            }
            CFRelease(selfCode);
        }

        if (out_is_adhoc) *out_is_adhoc = is_adhoc;
        if (out_is_app_bundle) *out_is_app_bundle = is_app_bundle;
        sck_write_err(bundle_id_buf, bundle_id_len, bundleId);
        sck_write_err(app_path_buf, app_path_len, appPath);
    }
}

void orrery_sck_free_buf(uint8_t *ptr) {
    if (ptr) {
        free(ptr);
    }
}

static BOOL is_sck_permission_error(NSError *error) {
    if (!error) return NO;
    // SCStreamErrorUserDeclined = -3801
    if (error.code == -3801) return YES;
    NSString *desc = [error.localizedDescription lowercaseString] ?: @"";
    return [desc containsString:@"declined"] || [desc containsString:@"permission"] || [desc containsString:@"tcc"];
}

int orrery_sck_capture_display(
    uint32_t target_w,
    uint32_t target_h,
    int grid_step,
    double click_x,
    double click_y,
    uint8_t **out_ptr,
    size_t *out_len,
    char *err_buf,
    size_t err_len
) {
    @autoreleasepool {
        if (out_ptr) *out_ptr = NULL;
        if (out_len) *out_len = 0;
        sck_write_err(err_buf, err_len, @"");

        CGDirectDisplayID mainDisplay = CGMainDisplayID();

        if (@available(macOS 14.0, *)) {
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            __block int resultCode = -9;
            __block CGImageRef captured = NULL;
            __block NSString *errMsg = nil;

            [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                                       onScreenWindowsOnly:YES
                                                         completionHandler:^(SCShareableContent * _Nullable content, NSError * _Nullable error) {
                if (error || !content) {
                    if (is_sck_permission_error(error)) {
                        g_sck_verified_ok = 0;
                        errMsg = @"屏幕录制权限未对当前进程生效：如刚在系统设置重新勾选了 Orrery，请点击顶部的「重启生效」重启一次 Orrery；若重打包后开关已开但仍拦截，请先在列表中移除(-)再重新添加。";
                        resultCode = -2;
                    } else {
                        errMsg = error ? error.localizedDescription : @"无法获取可截取的显示器列表";
                        resultCode = -3;
                    }
                    dispatch_semaphore_signal(sem);
                    return;
                }
                SCDisplay *picked = nil;
                for (SCDisplay *d in content.displays) {
                    if (d.displayID == mainDisplay) {
                        picked = d;
                        break;
                    }
                }
                if (!picked) {
                    picked = content.displays.firstObject;
                }
                if (!picked) {
                    errMsg = @"未检测到可用显示器";
                    resultCode = -4;
                    dispatch_semaphore_signal(sem);
                    return;
                }

                SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:picked excludingWindows:@[]];
                SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
                cfg.width = target_w > 0 ? (size_t)target_w : (size_t)picked.width;
                cfg.height = target_h > 0 ? (size_t)target_h : (size_t)picked.height;
                cfg.showsCursor = NO;

                [SCScreenshotManager captureImageWithFilter:filter
                                              configuration:cfg
                                          completionHandler:^(CGImageRef _Nullable image, NSError * _Nullable capErr) {
                    if (capErr || !image) {
                        if (is_sck_permission_error(capErr)) {
                            g_sck_verified_ok = 0;
                            errMsg = @"屏幕录制权限未对当前进程生效：如刚重新勾选了 Orrery，请点击「重启生效」重启一次 Orrery；若重打包后开关已开但仍拦截，请先移除(-)旧条目再重新勾选。";
                            resultCode = -2;
                        } else {
                            errMsg = capErr ? capErr.localizedDescription : @"ScreenCaptureKit 截屏返回空图像";
                            resultCode = -5;
                        }
                    } else {
                        captured = CGImageRetain(image);
                        g_sck_verified_ok = 1;
                        resultCode = 0;
                    }
                    dispatch_semaphore_signal(sem);
                }];
            }];

            long timedOut = dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(8 * NSEC_PER_SEC)));
            if (timedOut != 0) {
                sck_write_err(err_buf, err_len, @"ScreenCaptureKit 截屏超时");
                return -9;
            }
            if (resultCode != 0 || !captured) {
                sck_write_err(err_buf, err_len, errMsg ?: @"ScreenCaptureKit 截屏失败");
                return resultCode != 0 ? resultCode : -5;
            }
            CGImageRef annotated = create_annotated_image(captured, 0.0, 0.0, grid_step, click_x, click_y);
            int enc = encode_cgimage_png(annotated ?: captured, out_ptr, out_len, err_buf, err_len);
            if (annotated) CGImageRelease(annotated);
            CGImageRelease(captured);
            return enc;
        } else {
            sck_write_err(err_buf, err_len, @"需要 macOS 14.0+ 才支持 SCScreenshotManager");
            return -10;
        }
    }
}

int orrery_sck_capture_window(
    uint32_t window_id,
    uint32_t target_w,
    uint32_t target_h,
    double crop_x,
    double crop_y,
    double crop_w,
    double crop_h,
    int grid_step,
    double click_x,
    double click_y,
    uint8_t **out_ptr,
    size_t *out_len,
    char *err_buf,
    size_t err_len
) {
    @autoreleasepool {
        if (out_ptr) *out_ptr = NULL;
        if (out_len) *out_len = 0;
        sck_write_err(err_buf, err_len, @"");

        (void)CGMainDisplayID();

        if (@available(macOS 14.0, *)) {
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            __block int resultCode = -9;
            __block CGImageRef captured = NULL;
            __block NSString *errMsg = nil;

            [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                                       onScreenWindowsOnly:NO
                                                         completionHandler:^(SCShareableContent * _Nullable content, NSError * _Nullable error) {
                if (error || !content) {
                    if (is_sck_permission_error(error)) {
                        g_sck_verified_ok = 0;
                        errMsg = @"屏幕录制权限未对当前进程生效：如刚在系统设置重新勾选了 Orrery，请点击「重启生效」重启一次 Orrery；若重打包后开关已开但仍拦截，请先移除(-)旧条目再重新勾选。";
                        resultCode = -2;
                    } else {
                        errMsg = error ? error.localizedDescription : @"无法获取可截取窗口列表";
                        resultCode = -3;
                    }
                    dispatch_semaphore_signal(sem);
                    return;
                }
                SCWindow *picked = nil;
                for (SCWindow *w in content.windows) {
                    if (w.windowID == (CGWindowID)window_id) {
                        picked = w;
                        break;
                    }
                }
                if (!picked) {
                    errMsg = [NSString stringWithFormat:@"未在 ScreenCaptureKit 中找到窗口 #%u", window_id];
                    resultCode = -4;
                    dispatch_semaphore_signal(sem);
                    return;
                }

                SCContentFilter *filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:picked];
                SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
                size_t w = target_w > 0 ? (size_t)target_w : (size_t)MAX(1.0, round(picked.frame.size.width));
                size_t h = target_h > 0 ? (size_t)target_h : (size_t)MAX(1.0, round(picked.frame.size.height));
                cfg.width = w;
                cfg.height = h;
                cfg.showsCursor = NO;
                if (@available(macOS 14.2, *)) {
                    cfg.includeChildWindows = NO;
                    cfg.ignoreShadowsSingleWindow = YES;
                    cfg.ignoreGlobalClipSingleWindow = YES;
                }

                [SCScreenshotManager captureImageWithFilter:filter
                                              configuration:cfg
                                          completionHandler:^(CGImageRef _Nullable image, NSError * _Nullable capErr) {
                    if (capErr || !image) {
                        if (is_sck_permission_error(capErr)) {
                            g_sck_verified_ok = 0;
                            errMsg = @"屏幕录制权限未对当前进程生效：如刚重新勾选了 Orrery，请点击「重启生效」重启一次 Orrery；若重打包后开关已开但仍拦截，请先移除(-)旧条目再重新勾选。";
                            resultCode = -2;
                        } else {
                            errMsg = capErr ? capErr.localizedDescription : @"ScreenCaptureKit 窗口截屏返回空图像";
                            resultCode = -5;
                        }
                    } else {
                        captured = CGImageRetain(image);
                        g_sck_verified_ok = 1;
                        resultCode = 0;
                    }
                    dispatch_semaphore_signal(sem);
                }];
            }];

            long timedOut = dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(8 * NSEC_PER_SEC)));
            if (timedOut != 0) {
                sck_write_err(err_buf, err_len, @"ScreenCaptureKit 窗口截屏超时");
                return -9;
            }
            if (resultCode != 0 || !captured) {
                sck_write_err(err_buf, err_len, errMsg ?: @"ScreenCaptureKit 窗口截屏失败");
                return resultCode != 0 ? resultCode : -5;
            }

            CGImageRef finalImg = captured;
            CGImageRef cropped = NULL;
            double originX = 0.0;
            double originY = 0.0;
            if (crop_w > 0.0 && crop_h > 0.0) {
                size_t imgW = CGImageGetWidth(captured);
                size_t imgH = CGImageGetHeight(captured);
                double cx = MAX(0.0, MIN(crop_x, (double)(imgW > 0 ? imgW - 1 : 0)));
                double cy = MAX(0.0, MIN(crop_y, (double)(imgH > 0 ? imgH - 1 : 0)));
                double cw = MIN(crop_w, (double)imgW - cx);
                double ch = MIN(crop_h, (double)imgH - cy);
                if (cw >= 2.0 && ch >= 2.0) {
                    CGRect rect = CGRectMake(floor(cx), floor(cy), ceil(cw), ceil(ch));
                    cropped = CGImageCreateWithImageInRect(captured, rect);
                    if (cropped) {
                        finalImg = cropped;
                        originX = floor(cx);
                        originY = floor(cy);
                    }
                }
            }

            CGImageRef annotated = create_annotated_image(finalImg, originX, originY, grid_step, click_x, click_y);
            int enc = encode_cgimage_png(annotated ?: finalImg, out_ptr, out_len, err_buf, err_len);
            if (annotated) CGImageRelease(annotated);
            if (cropped) CGImageRelease(cropped);
            CGImageRelease(captured);
            return enc;
        } else {
            sck_write_err(err_buf, err_len, @"需要 macOS 14.0+ 才支持 SCScreenshotManager");
            return -10;
        }
    }
}
