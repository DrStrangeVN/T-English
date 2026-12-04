#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <arpa/inet.h>
#import <sys/socket.h>
#import <unistd.h>

static BOOL IsAllowedNativeURL(NSURL *url) {
    NSString *scheme = url.scheme.lowercaseString;
    NSString *host = url.host.lowercaseString;
    if (!url || url.user.length || url.password.length ||
        (! [scheme isEqualToString:@"http"] && ! [scheme isEqualToString:@"https"])) return NO;
    if ([host isEqualToString:@"127.0.0.1"] || [host isEqualToString:@"localhost"] ||
        [host isEqualToString:@"::1"] || [host isEqualToString:@"[::1]"] ||
        [host isEqualToString:@"api.openai.com"] || [host isEqualToString:@"generativelanguage.googleapis.com"] ||
        [host isEqualToString:@"api.anthropic.com"] || [host isEqualToString:@"openrouter.ai"] ||
        [host isEqualToString:@"api.deepseek.com"] || [host isEqualToString:@"api.groq.com"]) return YES;
    struct in_addr address;
    return inet_pton(AF_INET, host.UTF8String ?: "", &address) == 1 &&
        (ntohl(address.s_addr) & 0xffc00000U) == 0x64400000U;
}

static BOOL LocalVieneuPortInUse(void) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return YES;
    struct sockaddr_in addr = {};
    addr.sin_family = AF_INET; addr.sin_port = htons(8766);
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
    BOOL inUse = connect(fd, (struct sockaddr *)&addr, sizeof(addr)) == 0;
    close(fd);
    return inUse;
}


@interface BundleSchemeHandler : NSObject <WKURLSchemeHandler>
@property (nonatomic, copy) NSString *webRoot;
@end

@implementation BundleSchemeHandler

- (NSString *)mimeTypeForPath:(NSString *)path {
    NSString *ext = path.pathExtension.lowercaseString;
    if ([ext isEqualToString:@"html"]) return @"text/html; charset=utf-8";
    if ([ext isEqualToString:@"js"] || [ext isEqualToString:@"mjs"]) return @"application/javascript; charset=utf-8";
    if ([ext isEqualToString:@"css"]) return @"text/css; charset=utf-8";
    if ([ext isEqualToString:@"json"]) return @"application/json; charset=utf-8";
    if ([ext isEqualToString:@"svg"]) return @"image/svg+xml";
    if ([ext isEqualToString:@"png"]) return @"image/png";
    if ([ext isEqualToString:@"woff2"]) return @"font/woff2";
    return @"application/octet-stream";
}

- (void)webView:(WKWebView *)webView startURLSchemeTask:(id<WKURLSchemeTask>)urlSchemeTask {
    NSURL *url = urlSchemeTask.request.URL;
    NSString *rawPath = url.path;
    if (!rawPath || rawPath.length == 0 || [rawPath isEqualToString:@"/"]) {
        rawPath = @"/index.html";
    }
    if ([rawPath hasPrefix:@"/"]) {
        rawPath = [rawPath substringFromIndex:1];
    }

    // Canonicalize webRoot and resolved target path to prevent path traversal
    NSString *canonicalRoot = [[self.webRoot stringByResolvingSymlinksInPath] stringByStandardizingPath];
    NSString *allowedPrefix = [canonicalRoot hasSuffix:@"/"] ? canonicalRoot : [canonicalRoot stringByAppendingString:@"/"];
    NSString *candidate = [canonicalRoot stringByAppendingPathComponent:rawPath];
    NSString *canonicalTarget = [[candidate stringByResolvingSymlinksInPath] stringByStandardizingPath];

    if (![canonicalTarget hasPrefix:allowedPrefix] && ![canonicalTarget isEqualToString:canonicalRoot]) {
        NSData *forbidden = [@"Forbidden" dataUsingEncoding:NSUTF8StringEncoding];
        NSHTTPURLResponse *resp403 = [[NSHTTPURLResponse alloc] initWithURL:url
                                                                  statusCode:403
                                                                 HTTPVersion:@"HTTP/1.1"
                                                                headerFields:@{@"Content-Type": @"text/plain; charset=utf-8"}];
        [urlSchemeTask didReceiveResponse:resp403];
        [urlSchemeTask didReceiveData:forbidden];
        [urlSchemeTask didFinish];
        return;
    }

    NSFileManager *fm = [NSFileManager defaultManager];
    BOOL isDir = NO;
    if (![fm fileExistsAtPath:canonicalTarget isDirectory:&isDir] || isDir) {
        canonicalTarget = [canonicalRoot stringByAppendingPathComponent:@"index.html"];
    }

    NSData *data = [NSData dataWithContentsOfFile:canonicalTarget];
    if (!data) {
        NSError *err = [NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorFileDoesNotExist userInfo:nil];
        [urlSchemeTask didFailWithError:err];
        return;
    }

    NSDictionary *headers = @{
        @"Content-Type": [self mimeTypeForPath:canonicalTarget],
        @"Access-Control-Allow-Origin": @"tenglish://app",
        @"Cache-Control": @"no-cache"
    };
    NSHTTPURLResponse *response = [[NSHTTPURLResponse alloc] initWithURL:url
                                                              statusCode:200
                                                             HTTPVersion:@"HTTP/1.1"
                                                            headerFields:headers];
    [urlSchemeTask didReceiveResponse:response];
    [urlSchemeTask didReceiveData:data];
    [urlSchemeTask didFinish];
}

- (void)webView:(WKWebView *)webView stopURLSchemeTask:(id<WKURLSchemeTask>)urlSchemeTask {
    // No-op
}

@end

// Non-activating Floating Liquid Glass HUD Panel for macOS Desktop Vocabulary Notifications
@interface VocabHudPanel : NSPanel
@end

@implementation VocabHudPanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

@interface VocabHudContentView : NSVisualEffectView
@property (nonatomic, copy) void (^hoverChanged)(BOOL);
@property (nonatomic, strong) NSTrackingArea *hoverTracking;
@end
@implementation VocabHudContentView
- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    if (self.hoverTracking) [self removeTrackingArea:self.hoverTracking];
    self.hoverTracking = [[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:(NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect)
        owner:self userInfo:nil];
    [self addTrackingArea:self.hoverTracking];
}
- (void)mouseEntered:(NSEvent *)event { if (self.hoverChanged) self.hoverChanged(YES); }
- (void)mouseExited:(NSEvent *)event { if (self.hoverChanged) self.hoverChanged(NO); }
@end

@interface TEnglishAppDelegate : NSObject <NSApplicationDelegate, WKScriptMessageHandler, WKUIDelegate, NSURLSessionTaskDelegate>
@property (nonatomic, strong) NSWindow *window;
@property (nonatomic, strong) NSVisualEffectView *vibrancy;
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, strong) NSStatusItem *statusItem;
@property (nonatomic, strong) NSPopover *popover;
@property (nonatomic, strong) WKWebView *popoverWebView;
@property (nonatomic, strong) BundleSchemeHandler *schemeHandler;
@property (nonatomic, strong) NSTask *localVieneuTask;
@property (nonatomic, strong) VocabHudPanel *vocabHudPanel;
@property (nonatomic, strong) NSTimer *vocabHudTimer;
@property (nonatomic, strong) NSTimer *mcpInboxTimer;
@property (nonatomic, strong) dispatch_queue_t mcpQueue;
@property (nonatomic, assign) BOOL mcpWebReady;
@property (nonatomic, assign) NSTimeInterval vocabHudRemaining;
@property (nonatomic, strong) NSTextField *hudMeaningField;
@property (nonatomic, strong) NSTextField *hudExampleField;
@property (nonatomic, copy) NSString *activeHudCardId;
@property (nonatomic, assign) BOOL lightMode;
@property (nonatomic, copy) NSString *glassMode;
@property (nonatomic, assign) BOOL userReduceTransparency;
@end

@implementation TEnglishAppDelegate

// Monochrome template logo matching the stylized "T" + 3-bar "E" emblem for macOS Menu Bar
- (NSImage *)createTemplateSquircleLogo {
    NSImage *bundled = [NSImage imageNamed:@"MenuBarTemplate"];
    if (!bundled) {
        NSString *resPath = [[NSBundle mainBundle] pathForResource:@"MenuBarTemplate@2x" ofType:@"png"];
        if (!resPath) resPath = [[NSBundle mainBundle] pathForResource:@"MenuBarTemplate" ofType:@"png"];
        if (resPath) bundled = [[NSImage alloc] initWithContentsOfFile:resPath];
    }
    if (bundled) {
        [bundled setSize:NSMakeSize(18, 18)];
        [bundled setTemplate:YES];
        return bundled;
    }

    NSSize size = NSMakeSize(18, 18);
    NSImage *img = [[NSImage alloc] initWithSize:size];
    [img lockFocus];
    [[NSColor blackColor] setStroke];
    [[NSColor blackColor] setFill];
    NSBezierPath *bubble = [NSBezierPath bezierPath];
    [bubble moveToPoint:NSMakePoint(3.0, 14.2)];
    [bubble lineToPoint:NSMakePoint(15.0, 14.2)];
    [bubble lineToPoint:NSMakePoint(15.0, 6.2)];
    [bubble lineToPoint:NSMakePoint(8.2, 6.2)];
    [bubble lineToPoint:NSMakePoint(4.8, 3.2)];
    [bubble lineToPoint:NSMakePoint(4.8, 6.2)];
    [bubble lineToPoint:NSMakePoint(3.0, 6.2)];
    [bubble closePath];
    bubble.lineWidth = 1.45;
    bubble.lineJoinStyle = NSLineJoinStyleRound;
    [bubble stroke];
    [img unlockFocus];
    [img setTemplate:YES];
    return img;
}

- (WKWebViewConfiguration *)makeSharedWebConfig {
    WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
    config.websiteDataStore = [WKWebsiteDataStore defaultDataStore];
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
    [config setURLSchemeHandler:self.schemeHandler forURLScheme:@"tenglish"];
    [config.userContentController addScriptMessageHandler:self name:@"tenglish"];
    return config;
}

- (void)dispatchEventName:(NSString *)eventName payload:(NSDictionary *)payload toWebView:(WKWebView *)targetWebView {
    if (!targetWebView) return;
    NSError *err = nil;
    NSData *jsonData = [NSJSONSerialization dataWithJSONObject:payload options:0 error:&err];
    if (!jsonData || err) return;
    NSString *jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
    NSString *script = [NSString stringWithFormat:@"window.dispatchEvent(new CustomEvent('%@', { detail: %@ }));", eventName, jsonStr];
    dispatch_async(dispatch_get_main_queue(), ^{
        [targetWebView evaluateJavaScript:script completionHandler:nil];
    });
}

- (void)applyVibrancyAndAppearance {
    BOOL sysReduce = [NSWorkspace sharedWorkspace].accessibilityDisplayShouldReduceTransparency;
    BOOL effectiveReduce = sysReduce || self.userReduceTransparency;
    NSAppearance *appearance = [NSAppearance appearanceNamed:(self.lightMode ? NSAppearanceNameAqua : NSAppearanceNameDarkAqua)];
    [NSApp setAppearance:nil];
    self.window.appearance = appearance;
    if (self.popover) self.popover.appearance = appearance;
    if (self.statusItem.button) {
        self.statusItem.button.appearance = nil;
        self.statusItem.button.window.appearance = nil;
    }

    if (effectiveReduce) {
        self.vibrancy.hidden = YES;
        self.window.backgroundColor = self.lightMode
            ? [NSColor colorWithSRGBRed:0.957 green:0.961 blue:0.973 alpha:1.0]
            : [NSColor colorWithSRGBRed:0.047 green:0.055 blue:0.078 alpha:1.0];
    } else {
        self.vibrancy.hidden = NO;
        self.window.backgroundColor = [NSColor clearColor];
        BOOL solid = [self.glassMode isEqualToString:@"solid"];
        self.vibrancy.material = self.lightMode
            ? (solid ? NSVisualEffectMaterialWindowBackground : NSVisualEffectMaterialUnderWindowBackground)
            : (solid ? NSVisualEffectMaterialUnderWindowBackground : NSVisualEffectMaterialHUDWindow);
    }

    NSString *js = [NSString stringWithFormat:
        @"if(document.body){document.body.classList.toggle('reduce-transparency', %@);document.body.classList.toggle('light', %@);}",
        effectiveReduce ? @"true" : @"false",
        self.lightMode ? @"true" : @"false"];
    [self.webView evaluateJavaScript:js completionHandler:nil];
    if (self.popoverWebView) {
        [self.popoverWebView evaluateJavaScript:js completionHandler:nil];
    }
}

- (void)accessibilityDisplayOptionsDidChange:(NSNotification *)note {
    [self applyVibrancyAndAppearance];
}

- (void)windowOcclusionChanged:(NSNotification *)note {
    BOOL visible = (self.window.occlusionState & NSWindowOcclusionStateVisible) != 0;
    self.vibrancy.state = visible ? NSVisualEffectStateFollowsWindowActiveState : NSVisualEffectStateInactive;
}

// Grant microphone permission inside WKWebView for our bundled tenglish:// origin
- (void)webView:(WKWebView *)webView
    requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
                          initiatedByFrame:(WKFrameInfo *)frame
                                      type:(WKMediaCaptureType)type
                           decisionHandler:(void (^)(WKPermissionDecision))decisionHandler API_AVAILABLE(macos(12.0)) {
    if ([origin.protocol isEqualToString:@"tenglish"] && [origin.host isEqualToString:@"app"]) {
        decisionHandler(WKPermissionDecisionGrant);
    } else {
        decisionHandler(WKPermissionDecisionDeny);
    }
}

- (void)saveFileWithSuggestedName:(NSString *)filename content:(NSString *)content {
    NSSavePanel *panel = [NSSavePanel savePanel];
    panel.nameFieldStringValue = filename.length > 0 ? filename : @"T-English-Export.csv";
    panel.canCreateDirectories = YES;
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        if (result == NSModalResponseOK && panel.URL) {
            NSError *err = nil;
            [content writeToURL:panel.URL atomically:YES encoding:NSUTF8StringEncoding error:&err];
        }
    }];
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request
    completionHandler:(void (^)(NSURLRequest *))completionHandler {
    completionHandler(IsAllowedNativeURL(request.URL) ? request : nil);
}

- (void)updateStatusSummary:(NSString *)summary {
    if ([summary isKindOfClass:[NSString class]] && self.statusItem.button) {
        self.statusItem.button.toolTip = [NSString stringWithFormat:@"T-English — %@", summary];
    }
}

// MCP Bridge Storage Helpers (~/Library/Application Support/T-English/{mcp-state.json, mcp-inbox/})
- (dispatch_queue_t)ensureMcpQueue {
    if (!self.mcpQueue) {
        self.mcpQueue = dispatch_queue_create("com.drstrangevn.tenglish.mcp", DISPATCH_QUEUE_SERIAL);
    }
    return self.mcpQueue;
}

- (NSString *)mcpDataDirectory {
    NSString *envDir = [NSProcessInfo processInfo].environment[@"T_ENGLISH_DATA_DIR"];
    if (envDir.length > 0) return envDir;
    NSString *appSupport = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/T-English"];
    return appSupport;
}

- (NSString *)resolvedMcpServerPath {
    NSString *bundled = [[NSBundle mainBundle].resourcePath stringByAppendingPathComponent:@"mcp-server/t-english-mcp.mjs"];
    if (bundled.length > 0 && [[NSFileManager defaultManager] fileExistsAtPath:bundled]) {
        return bundled;
    }
    return @"/Applications/T-English.app/Contents/Resources/mcp-server/t-english-mcp.mjs";
}

- (void)handleSyncMcpState:(NSDictionary *)dict {
    NSString *content = [dict[@"content"] isKindOfClass:[NSString class]] ? dict[@"content"] : nil;
    if (!content || content.length == 0 || content.length > 8 * 1024 * 1024) return;
    NSString *dir = [self mcpDataDirectory];
    NSData *data = [content dataUsingEncoding:NSUTF8StringEncoding];
    if (!data) return;
    dispatch_async([self ensureMcpQueue], ^{
        NSFileManager *fm = [NSFileManager defaultManager];
        if (![fm fileExistsAtPath:dir]) {
            [fm createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
        }
        NSString *statePath = [dir stringByAppendingPathComponent:@"mcp-state.json"];
        [data writeToFile:statePath atomically:YES];
    });
}

- (void)handleGetMcpBridgeStatus:(NSDictionary *)dict fromWebView:(WKWebView *)sourceWebView {
    NSString *requestId = [dict[@"requestId"] isKindOfClass:[NSString class]] ? dict[@"requestId"] : @"";
    NSString *dir = [self mcpDataDirectory];
    NSString *mcpServerPath = [self resolvedMcpServerPath];
    dispatch_async([self ensureMcpQueue], ^{
        NSString *statePath = [dir stringByAppendingPathComponent:@"mcp-state.json"];
        NSString *inboxDir = [dir stringByAppendingPathComponent:@"mcp-inbox"];
        NSString *legacyInboxPath = [dir stringByAppendingPathComponent:@"mcp-inbox.json"];
        NSFileManager *fm = [NSFileManager defaultManager];
        BOOL exists = [fm fileExistsAtPath:statePath];
        unsigned long long bytes = exists ? [[[fm attributesOfItemAtPath:statePath error:nil] objectForKey:NSFileSize] unsignedLongLongValue] : 0;
        NSUInteger pendingCount = 0;
        if ([fm fileExistsAtPath:inboxDir]) {
            for (NSString *fname in [fm contentsOfDirectoryAtPath:inboxDir error:nil]) {
                if ([fname hasSuffix:@".json"] && ![fname hasSuffix:@".tmp"]) pendingCount += 1;
            }
        }
        NSDictionary *payload = @{
            @"requestId": requestId,
            @"dataDir": dir,
            @"statePath": statePath,
            @"inboxPath": legacyInboxPath,
            @"inboxDir": inboxDir,
            @"mcpServerPath": mcpServerPath,
            @"pendingInboxCount": @(pendingCount),
            @"stateExists": @(exists),
            @"stateBytes": @(bytes)
        };
        dispatch_async(dispatch_get_main_queue(), ^{
            [self dispatchEventName:@"tenglish-mcp-status" payload:payload toWebView:sourceWebView];
        });
    });
}

- (void)pollMcpInbox {
    // Wait until WKWebView React shell signals mcpReady so cold-start queued commands are never dropped
    if (self.webView != nil && !self.mcpWebReady) return;
    NSString *dir = [self mcpDataDirectory];
    dispatch_async([self ensureMcpQueue], ^{
        NSFileManager *fm = [NSFileManager defaultManager];
        NSMutableArray<NSDictionary *> *collected = [NSMutableArray array];

        // 1. Race-free per-command directory queue (mcp-inbox/*.json)
        NSString *inboxDir = [dir stringByAppendingPathComponent:@"mcp-inbox"];
        if ([fm fileExistsAtPath:inboxDir]) {
            NSArray<NSString *> *entries = [[fm contentsOfDirectoryAtPath:inboxDir error:nil]
                sortedArrayUsingSelector:@selector(compare:)];
            for (NSString *fname in entries) {
                if (![fname hasSuffix:@".json"] || [fname hasSuffix:@".tmp"]) continue;
                NSString *fullPath = [inboxDir stringByAppendingPathComponent:fname];
                NSData *raw = [NSData dataWithContentsOfFile:fullPath];
                // Remove only this exact command file immediately after reading (zero race with concurrent producers)
                [fm removeItemAtPath:fullPath error:nil];
                if (!raw || raw.length == 0) continue;
                NSError *err = nil;
                id parsed = [NSJSONSerialization JSONObjectWithData:raw options:0 error:&err];
                if (!err && [parsed isKindOfClass:[NSDictionary class]]) {
                    [collected addObject:(NSDictionary *)parsed];
                }
            }
        }

        // 2. Legacy array file compatibility (mcp-inbox.json)
        NSString *legacyInboxPath = [dir stringByAppendingPathComponent:@"mcp-inbox.json"];
        if ([fm fileExistsAtPath:legacyInboxPath]) {
            NSData *raw = [NSData dataWithContentsOfFile:legacyInboxPath];
            if (raw && raw.length > 2) {
                NSError *err = nil;
                id parsed = [NSJSONSerialization JSONObjectWithData:raw options:0 error:&err];
                if (!err && [parsed isKindOfClass:[NSArray class]]) {
                    NSArray *commands = (NSArray *)parsed;
                    if (commands.count > 0) {
                        [@"[]" writeToFile:legacyInboxPath atomically:YES encoding:NSUTF8StringEncoding error:nil];
                        for (id item in commands) {
                            if ([item isKindOfClass:[NSDictionary class]]) {
                                [collected addObject:(NSDictionary *)item];
                            }
                        }
                    }
                }
            }
        }

        if (collected.count == 0) return;
        dispatch_async(dispatch_get_main_queue(), ^{
            for (NSDictionary *cmd in collected) {
                [self dispatchEventName:@"tenglish-mcp-command" payload:cmd toWebView:self.webView];
            }
        });
    });
}

- (void)setupMainMenu {
    NSMenu *mainMenu = [[NSMenu alloc] init];

    NSMenuItem *appItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:appItem];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:@"T-English"];
    [appMenu addItemWithTitle:@"Hide T-English" action:@selector(hide:) keyEquivalent:@"h"];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:@"Quit T-English" action:@selector(terminate:) keyEquivalent:@"q"];
    appItem.submenu = appMenu;

    NSMenuItem *editItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:editItem];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"Edit"];
    [editMenu addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    NSMenuItem *redoItem = [editMenu addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
    redoItem.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    editItem.submenu = editMenu;

    NSMenuItem *winItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:winItem];
    NSMenu *winMenu = [[NSMenu alloc] initWithTitle:@"Window"];
    [winMenu addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [winMenu addItemWithTitle:@"Close Window" action:@selector(performClose:) keyEquivalent:@"w"];
    winItem.submenu = winMenu;

    [NSApp setMainMenu:mainMenu];
}

// Universal native HTTP proxy (eliminates WKWebView CORS / PNA issues for VieNeu 8765/8766 & Ollama 11434)
- (void)handleNativeHttpRequest:(NSDictionary *)dict eventName:(NSString *)eventName fromWebView:(WKWebView *)sourceWebView {
    NSString *requestId = [dict[@"requestId"] isKindOfClass:[NSString class]] ? dict[@"requestId"] : @"";
    NSString *urlString = [dict[@"url"] isKindOfClass:[NSString class]] ? dict[@"url"] : @"";
    NSString *method = [dict[@"method"] isKindOfClass:[NSString class]] ? dict[@"method"] : @"GET";
    NSString *token = [dict[@"token"] isKindOfClass:[NSString class]] ? dict[@"token"] : @"";
    NSString *bodyStr = [dict[@"body"] isKindOfClass:[NSString class]] ? dict[@"body"] : nil;
    NSDictionary *extraHeaders = [dict[@"headers"] isKindOfClass:[NSDictionary class]] ? dict[@"headers"] : nil;
    NSNumber *timeoutMsNum = [dict[@"timeoutMs"] isKindOfClass:[NSNumber class]] ? dict[@"timeoutMs"] : nil;
    NSTimeInterval timeoutSec = timeoutMsNum ? MAX(0.1, MIN(60.0, [timeoutMsNum doubleValue] / 1000.0)) : 25.0;

    NSURL *url = [NSURL URLWithString:urlString];
    if (!IsAllowedNativeURL(url)) {
        [self dispatchEventName:eventName payload:@{
            @"requestId": requestId,
            @"ok": @NO,
            @"status": @0,
            @"error": @"HTTP URL host is not allowed"
        } toWebView:sourceWebView];
        return;
    }

    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url
                                                       cachePolicy:NSURLRequestReloadIgnoringLocalCacheData
                                                   timeoutInterval:timeoutSec];
    req.HTTPMethod = method.uppercaseString;
    if (token.length > 0) {
        [req setValue:token forHTTPHeaderField:@"X-VieNeu-Studio-Token"];
        [req setValue:[NSString stringWithFormat:@"Bearer %@", token] forHTTPHeaderField:@"Authorization"];
    }
    if (extraHeaders) {
        for (id key in extraHeaders) {
            id val = extraHeaders[key];
            if ([key isKindOfClass:[NSString class]] && [val isKindOfClass:[NSString class]]) {
                [req setValue:(NSString *)val forHTTPHeaderField:(NSString *)key];
            }
        }
    }
    if (bodyStr && ([req.HTTPMethod isEqualToString:@"POST"] || [req.HTTPMethod isEqualToString:@"PUT"])) {
        if (![req valueForHTTPHeaderField:@"Content-Type"]) {
            [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
        }
        req.HTTPBody = [bodyStr dataUsingEncoding:NSUTF8StringEncoding];
    }

    NSURLSession *session = [NSURLSession sessionWithConfiguration:[NSURLSessionConfiguration ephemeralSessionConfiguration] delegate:self delegateQueue:nil];
    NSURLSessionDataTask *task = [session dataTaskWithRequest:req
        completionHandler:^(NSData * _Nullable data, NSURLResponse * _Nullable response, NSError * _Nullable error) {
            if (error || !response) {
                [self dispatchEventName:eventName payload:@{
                    @"requestId": requestId,
                    @"ok": @NO,
                    @"status": @0,
                    @"error": error ? error.localizedDescription : @"Connection failed"
                } toWebView:sourceWebView];
                return;
            }
            NSHTTPURLResponse *httpResp = (NSHTTPURLResponse *)response;
            NSInteger status = httpResp.statusCode;
            BOOL ok = (status >= 200 && status < 300);
            NSString *contentType = httpResp.MIMEType ?: @"application/octet-stream";
            NSString *sampleRateHeader = [httpResp valueForHTTPHeaderField:@"X-Sample-Rate"];
            NSString *ignoredHeader = [httpResp valueForHTTPHeaderField:@"X-VieNeu-Ignored"] ?: @"";
            NSInteger sampleRate = sampleRateHeader ? [sampleRateHeader integerValue] : 48000;
            NSString *b64 = data ? [data base64EncodedStringWithOptions:0] : @"";

            [self dispatchEventName:eventName payload:@{
                @"requestId": requestId,
                @"ok": @(ok),
                @"status": @(status),
                @"contentType": contentType,
                @"vieneuIgnored": ignoredHeader,
                @"sampleRate": @(sampleRate > 0 ? sampleRate : 48000),
                @"bodyBase64": b64
            } toWebView:sourceWebView];
        }];
    [task resume];
    [session finishTasksAndInvalidate];
}

// 1-Click Local Direct VieNeu-TTS v3 Turbo Engine Launcher (port 8766, 48kHz ONNX int8, 108 voices)
- (void)handleStartLocalVieneu:(NSDictionary *)dict fromWebView:(WKWebView *)sourceWebView {
    NSString *requestId = [dict[@"requestId"] isKindOfClass:[NSString class]] ? dict[@"requestId"] : @"";
    NSInteger port = 8766;

    if ((self.localVieneuTask && self.localVieneuTask.isRunning) || LocalVieneuPortInUse()) {
        [self dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
            @"requestId": requestId,
            @"ok": @YES,
            @"running": @YES,
            @"port": @(port),
            @"message": @"VieNeu Direct Engine đã đang chạy sẵn trên máy."
        } toWebView:sourceWebView];
        return;
    }

    NSString *homeDir = NSHomeDirectory();
    NSString *runtimeDir = [homeDir stringByAppendingPathComponent:@"Developer/chua-vieneu-runtime"];
    NSString *pythonPath = [runtimeDir stringByAppendingPathComponent:@".venv/bin/python"];
    NSString *repoDir = [runtimeDir stringByAppendingPathComponent:@"VieNeu-TTS"];
    NSFileManager *fm = [NSFileManager defaultManager];

    if (![fm isExecutableFileAtPath:pythonPath] || ![fm fileExistsAtPath:repoDir]) {
        [self dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
            @"requestId": requestId,
            @"ok": @NO,
            @"running": @NO,
            @"message": @"Không tìm thấy runtime VieNeu tại ~/Developer/chua-vieneu-runtime."
        } toWebView:sourceWebView];
        return;
    }

    @try {
        NSTask *task = [[NSTask alloc] init];
        task.executableURL = [NSURL fileURLWithPath:pythonPath];
        task.currentDirectoryURL = [NSURL fileURLWithPath:repoDir];
        task.arguments = @[
            @"-m", @"uvicorn", @"apps.openai_speech:app",
            @"--host", @"127.0.0.1",
            @"--port", [NSString stringWithFormat:@"%ld", (long)port],
            @"--workers", @"1",
            @"--no-access-log"
        ];

        NSMutableDictionary *env = [NSMutableDictionary dictionaryWithDictionary:[NSProcessInfo processInfo].environment];
        NSString *srcDir = [repoDir stringByAppendingPathComponent:@"src"];
        NSString *onnxDir = [runtimeDir stringByAppendingPathComponent:@"models/onnx_int8"];
        env[@"PYTHONPATH"] = [NSString stringWithFormat:@"%@:%@", repoDir, srcDir];
        env[@"VIENEU_BACKEND"] = @"onnx";
        env[@"VIENEU_DEVICE"] = @"cpu";
        env[@"VIENEU_PRECISION"] = @"int8";
        if ([fm fileExistsAtPath:onnxDir]) {
            env[@"VIENEU_ONNX_DIR"] = onnxDir;
        }
        env[@"VIENEU_MAX_STREAMS"] = @"2";
        env[@"HF_HUB_OFFLINE"] = @"1";
        env[@"HF_HOME"] = [homeDir stringByAppendingPathComponent:@".cache/huggingface"];
        env[@"VIENEU_HOME"] = [homeDir stringByAppendingPathComponent:@".vieneu"];
        task.environment = env;
        task.standardOutput = [NSFileHandle fileHandleWithNullDevice];
        task.standardError = [NSFileHandle fileHandleWithNullDevice];

        NSError *launchErr = nil;
        BOOL started = [task launchAndReturnError:&launchErr];
        if (!started || launchErr) {
            [self dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
                @"requestId": requestId,
                @"ok": @NO,
                @"running": @NO,
                @"message": launchErr ? launchErr.localizedDescription : @"Không thể khởi chạy tiến trình VieNeu."
            } toWebView:sourceWebView];
            return;
        }
        self.localVieneuTask = task;

        [self dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
            @"requestId": requestId,
            @"ok": @YES,
            @"running": @YES,
            @"port": @(port),
            @"message": [NSString stringWithFormat:@"Đang khởi chạy VieNeu Direct Engine (ONNX 48kHz) tại cổng %ld (~3 giây)...", (long)port]
        } toWebView:sourceWebView];
    } @catch (NSException *ex) {
        [self dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
            @"requestId": requestId,
            @"ok": @NO,
            @"running": @NO,
            @"message": ex.reason ?: @"Lỗi ngoại lệ khi khởi chạy VieNeu Direct Engine"
        } toWebView:sourceWebView];
    }
}

- (void)handleCheckLocalVieneuStatus:(NSDictionary *)dict fromWebView:(WKWebView *)sourceWebView {
    BOOL running = LocalVieneuPortInUse();
    [self dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
        @"requestId": dict[@"requestId"] ?: @"", @"ok": @YES, @"running": @(running), @"port": @8766,
        @"message": running ? @"Cổng VieNeu Direct 8766 đang hoạt động." : @"Cổng VieNeu Direct 8766 chưa mở."
    } toWebView:sourceWebView];
}

- (void)handleStopLocalVieneu:(NSDictionary *)dict fromWebView:(WKWebView *)sourceWebView {
    NSString *requestId = [dict[@"requestId"] isKindOfClass:[NSString class]] ? dict[@"requestId"] : @"";
    if (self.localVieneuTask && self.localVieneuTask.isRunning) {
        [self.localVieneuTask terminate];
    }
    self.localVieneuTask = nil;
    [self dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
        @"requestId": requestId,
        @"ok": @YES,
        @"running": @NO,
        @"message": @"Đã tắt tiến trình VieNeu Direct Engine cục bộ."
    } toWebView:sourceWebView];
}

// Native macOS Floating Liquid Glass Vocabulary Notification HUD
- (void)dismissVocabHud {
    [self.vocabHudTimer invalidate];
    self.vocabHudTimer = nil;
    if (self.vocabHudPanel) {
        [self.vocabHudPanel orderOut:nil];
    }
}

- (void)hudHoverChanged:(BOOL)hovering {
    if (hovering) {
        if (self.vocabHudTimer) self.vocabHudRemaining = MAX(0.1, self.vocabHudTimer.fireDate.timeIntervalSinceNow);
        [self.vocabHudTimer invalidate];
        self.vocabHudTimer = nil;
    } else if (self.vocabHudPanel.isVisible && !self.vocabHudTimer) {
        self.vocabHudTimer = [NSTimer scheduledTimerWithTimeInterval:MAX(0.1, self.vocabHudRemaining)
            target:self selector:@selector(dismissVocabHud) userInfo:nil repeats:NO];
    }
}

- (void)hudRevealClicked:(NSButton *)sender {
    self.hudMeaningField.hidden = NO;
    self.hudExampleField.hidden = NO;
    sender.hidden = YES;
}

- (void)hudSnoozeClicked:(id)sender {
    NSString *cid = self.activeHudCardId;
    [self dismissVocabHud];
    if (cid) [self dispatchEventName:@"tenglish-vocab-hud-action"
        payload:@{@"type": @"snooze", @"cardId": cid} toWebView:self.webView];
}

- (void)hudSpeakClicked:(id)sender {
    if (!self.activeHudCardId) return;
    [self dispatchEventName:@"tenglish-vocab-hud-action"
                    payload:@{@"type": @"speak", @"cardId": self.activeHudCardId}
                  toWebView:self.webView];
}

- (void)hudRememberedClicked:(id)sender {
    NSString *cid = self.activeHudCardId;
    [self dismissVocabHud];
    if (!cid) return;
    [self dispatchEventName:@"tenglish-vocab-hud-action"
                    payload:@{@"type": @"rate", @"cardId": cid, @"rating": @(3)}
                  toWebView:self.webView];
}

- (void)hudAgainClicked:(id)sender {
    NSString *cid = self.activeHudCardId;
    [self dismissVocabHud];
    if (!cid) return;
    [self dispatchEventName:@"tenglish-vocab-hud-action"
                    payload:@{@"type": @"rate", @"cardId": cid, @"rating": @(1)}
                  toWebView:self.webView];
}

- (void)hudOpenAppClicked:(id)sender {
    [self dismissVocabHud];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
    [self dispatchEventName:@"tenglish-vocab-hud-action"
                    payload:@{@"type": @"open", @"cardId": self.activeHudCardId ?: @""}
                  toWebView:self.webView];
}

- (void)hudCloseClicked:(id)sender {
    NSString *cid = self.activeHudCardId;
    [self dismissVocabHud];
    if (!cid) return;
    [self dispatchEventName:@"tenglish-vocab-hud-action"
                    payload:@{@"type": @"dismiss", @"cardId": cid}
                  toWebView:self.webView];
}

- (void)showNativeVocabHud:(NSDictionary *)dict {
    NSString *cardId = [dict[@"cardId"] isKindOfClass:[NSString class]] ? dict[@"cardId"] : @"";
    NSString *word = [dict[@"word"] isKindOfClass:[NSString class]] ? dict[@"word"] : @"Vocabulary";
    NSString *ipa = [dict[@"ipa"] isKindOfClass:[NSString class]] ? dict[@"ipa"] : @"";
    NSString *meaningVi = [dict[@"meaningVi"] isKindOfClass:[NSString class]] ? dict[@"meaningVi"] : @"";
    NSString *example = [dict[@"example"] isKindOfClass:[NSString class]] ? dict[@"example"] : @"";
    NSString *cefr = [dict[@"cefr"] isKindOfClass:[NSString class]] ? dict[@"cefr"] : @"B2";

    self.activeHudCardId = cardId;
    [self dismissVocabHud];

    NSScreen *screen = [NSScreen mainScreen];
    NSRect visible = screen ? screen.visibleFrame : NSMakeRect(0, 0, 1440, 900);
    CGFloat w = 368.0;
    CGFloat h = 210.0;
    NSRect frame = NSMakeRect(NSMaxX(visible) - w - 18.0, NSMaxY(visible) - h - 18.0, w, h);

    VocabHudPanel *panel = [[VocabHudPanel alloc] initWithContentRect:frame
                                                            styleMask:(NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel)
                                                              backing:NSBackingStoreBuffered
                                                                defer:NO];
    panel.level = NSFloatingWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    panel.opaque = NO;
    panel.backgroundColor = [NSColor clearColor];
    panel.hasShadow = YES;
    panel.appearance = [NSAppearance appearanceNamed:(self.lightMode ? NSAppearanceNameAqua : NSAppearanceNameDarkAqua)];

    VocabHudContentView *bg = [[VocabHudContentView alloc] initWithFrame:NSMakeRect(0, 0, w, h)];
    __weak TEnglishAppDelegate *weakSelf = self;
    bg.hoverChanged = ^(BOOL hovering) { [weakSelf hudHoverChanged:hovering]; };
    bg.material = self.lightMode ? NSVisualEffectMaterialPopover : NSVisualEffectMaterialHUDWindow;
    bg.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    bg.state = NSVisualEffectStateActive;
    bg.wantsLayer = YES;
    bg.layer.cornerRadius = 18.0;
    bg.layer.masksToBounds = YES;
    bg.layer.borderWidth = 1.0;
    bg.layer.borderColor = self.lightMode
        ? [NSColor colorWithWhite:0.0 alpha:0.12].CGColor
        : [NSColor colorWithWhite:1.0 alpha:0.18].CGColor;

    // Header badge
    NSTextField *badge = [NSTextField labelWithString:[NSString stringWithFormat:@"T-English · Học Từ Vựng · %@", cefr]];
    badge.frame = NSMakeRect(16, h - 28, w - 54, 16);
    badge.font = [NSFont systemFontOfSize:11 weight:NSFontWeightSemibold];
    badge.textColor = [NSColor colorWithSRGBRed:0.22 green:0.74 blue:0.97 alpha:1.0];
    [bg addSubview:badge];

    NSButton *closeBtn = [NSButton buttonWithTitle:@"✕" target:self action:@selector(hudCloseClicked:)];
    closeBtn.frame = NSMakeRect(w - 34, h - 32, 24, 22);
    closeBtn.bezelStyle = NSBezelStyleInline;
    closeBtn.bordered = NO;
    [bg addSubview:closeBtn];

    // Word + IPA
    NSTextField *wordField = [NSTextField labelWithString:word];
    wordField.frame = NSMakeRect(16, h - 58, w - 32, 26);
    wordField.font = [NSFont systemFontOfSize:20 weight:NSFontWeightBold];
    wordField.lineBreakMode = NSLineBreakByTruncatingTail;
    [bg addSubview:wordField];

    NSTextField *ipaField = [NSTextField labelWithString:ipa];
    ipaField.frame = NSMakeRect(16, h - 76, w - 32, 16);
    ipaField.font = [NSFont monospacedSystemFontOfSize:12 weight:NSFontWeightMedium];
    ipaField.textColor = [NSColor colorWithSRGBRed:0.22 green:0.74 blue:0.97 alpha:1.0];
    [bg addSubview:ipaField];

    // Meaning VI
    NSTextField *meaningField = [NSTextField labelWithString:meaningVi];
    meaningField.frame = NSMakeRect(16, h - 102, w - 32, 22);
    meaningField.font = [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold];
    meaningField.lineBreakMode = NSLineBreakByTruncatingTail;
    [bg addSubview:meaningField];

    // Example
    NSTextField *exField = [NSTextField wrappingLabelWithString:example];
    exField.frame = NSMakeRect(16, 72, w - 32, 28);
    exField.font = [NSFont systemFontOfSize:11.5 weight:NSFontWeightRegular];
    exField.textColor = [NSColor secondaryLabelColor];
    exField.maximumNumberOfLines = 2;
    exField.lineBreakMode = NSLineBreakByTruncatingTail;
    [bg addSubview:exField];
    self.hudMeaningField = meaningField;
    self.hudExampleField = exField;
    BOOL hideMeaning = [dict[@"hideMeaning"] boolValue];
    meaningField.hidden = hideMeaning;
    exField.hidden = hideMeaning;
    NSButton *revealBtn = [NSButton buttonWithTitle:@"Xem nghĩa" target:self action:@selector(hudRevealClicked:)];
    revealBtn.frame = NSMakeRect(16, h - 106, 108, 28);
    revealBtn.bezelStyle = NSBezelStyleRounded;
    revealBtn.hidden = !hideMeaning;
    [bg addSubview:revealBtn];
    NSButton *snoozeBtn = [NSButton buttonWithTitle:@"Hoãn 10p" target:self action:@selector(hudSnoozeClicked:)];
    snoozeBtn.frame = NSMakeRect(16, 41, 100, 28);
    snoozeBtn.bezelStyle = NSBezelStyleRounded;
    [bg addSubview:snoozeBtn];

    // Action Buttons
    NSButton *speakBtn = [NSButton buttonWithTitle:@"Nghe" target:self action:@selector(hudSpeakClicked:)];
    speakBtn.frame = NSMakeRect(14, 10, 68, 28);
    speakBtn.bezelStyle = NSBezelStyleRounded;
    [bg addSubview:speakBtn];

    NSButton *againBtn = [NSButton buttonWithTitle:@"Ôn lại" target:self action:@selector(hudAgainClicked:)];
    againBtn.frame = NSMakeRect(86, 10, 72, 28);
    againBtn.bezelStyle = NSBezelStyleRounded;
    [bg addSubview:againBtn];

    NSButton *goodBtn = [NSButton buttonWithTitle:@"Đã nhớ" target:self action:@selector(hudRememberedClicked:)];
    goodBtn.frame = NSMakeRect(162, 10, 88, 28);
    goodBtn.bezelStyle = NSBezelStyleRounded;
    goodBtn.keyEquivalent = @"\r";
    [bg addSubview:goodBtn];

    NSButton *openBtn = [NSButton buttonWithTitle:@"Mở App" target:self action:@selector(hudOpenAppClicked:)];
    openBtn.frame = NSMakeRect(256, 10, 96, 28);
    openBtn.bezelStyle = NSBezelStyleRounded;
    [bg addSubview:openBtn];

    panel.contentView = bg;
    self.vocabHudPanel = panel;
    [panel orderFrontRegardless];

    self.vocabHudRemaining = 18.0;
    self.vocabHudTimer = [NSTimer scheduledTimerWithTimeInterval:18.0
                                                          target:self
                                                        selector:@selector(dismissVocabHud)
                                                        userInfo:nil
                                                         repeats:NO];
}

- (void)userContentController:(WKUserContentController *)userContentController
      didReceiveScriptMessage:(WKScriptMessage *)message {
    if (![message.body isKindOfClass:[NSDictionary class]]) return;
    NSDictionary *dict = (NSDictionary *)message.body;
    NSString *action = dict[@"action"];

    if ([action isEqualToString:@"vieneuRequest"]) {
        [self handleNativeHttpRequest:dict eventName:@"tenglish-vieneu-response" fromWebView:message.webView];
        return;
    }

    if ([action isEqualToString:@"nativeHttpRequest"]) {
        [self handleNativeHttpRequest:dict eventName:@"tenglish-http-response" fromWebView:message.webView];
        return;
    }

    if ([action isEqualToString:@"checkLocalVieneuStatus"]) {
        [self handleCheckLocalVieneuStatus:dict fromWebView:message.webView];
        return;
    }

    if ([action isEqualToString:@"startLocalVieneu"]) {
        [self handleStartLocalVieneu:dict fromWebView:message.webView];
        return;
    }

    if ([action isEqualToString:@"stopLocalVieneu"]) {
        [self handleStopLocalVieneu:dict fromWebView:message.webView];
        return;
    }

    if ([action isEqualToString:@"showVocabNotification"]) {
        dispatch_async(dispatch_get_main_queue(), ^{
            [self showNativeVocabHud:dict];
        });
        return;
    }

    if ([action isEqualToString:@"saveFile"]) {
        NSString *filename = [dict[@"filename"] isKindOfClass:[NSString class]] ? dict[@"filename"] : @"export.csv";
        NSString *content = [dict[@"content"] isKindOfClass:[NSString class]] ? dict[@"content"] : @"";
        [self saveFileWithSuggestedName:filename content:content];
        return;
    }

    if ([action isEqualToString:@"syncMcpState"]) {
        [self handleSyncMcpState:dict];
        return;
    }

    if ([action isEqualToString:@"mcpReady"]) {
        self.mcpWebReady = YES;
        [self pollMcpInbox];
        return;
    }

    if ([action isEqualToString:@"getMcpBridgeStatus"]) {
        [self handleGetMcpBridgeStatus:dict fromWebView:message.webView];
        return;
    }

    if ([action isEqualToString:@"stateUpdated"]) {
        if (self.popoverWebView) {
            WKWebView *other = (message.webView == self.webView) ? self.popoverWebView : self.webView;
            [other evaluateJavaScript:@"window.dispatchEvent(new CustomEvent('tenglish-sync'));" completionHandler:nil];
        }
        return;
    }

    NSString *theme = dict[@"theme"];
    NSString *glass = dict[@"glass"];
    NSString *summary = dict[@"statusSummary"];
    NSNumber *reduceNum = dict[@"reduceTransparency"];

    BOOL appearanceChanged = NO;
    if ([theme isKindOfClass:[NSString class]]) {
        appearanceChanged |= self.lightMode != [theme isEqualToString:@"light"];
        self.lightMode = [theme isEqualToString:@"light"];
    }
    if ([glass isKindOfClass:[NSString class]]) {
        appearanceChanged |= ![self.glassMode isEqualToString:glass];
        self.glassMode = glass;
    }
    if ([reduceNum isKindOfClass:[NSNumber class]]) {
        appearanceChanged |= self.userReduceTransparency != [reduceNum boolValue];
        self.userReduceTransparency = [reduceNum boolValue];
    }
    [self updateStatusSummary:summary];
    if (appearanceChanged) [self applyVibrancyAndAppearance];
}

// Lazy-create popoverWebView on first Menu Bar click (saves ~150MB RAM on cold launch)
- (void)ensurePopoverCreated {
    if (self.popover && self.popoverWebView) return;
    NSViewController *popVC = [[NSViewController alloc] init];
    self.popoverWebView = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 364, 480)
                                             configuration:[self makeSharedWebConfig]];
    self.popoverWebView.UIDelegate = self;
    [self.popoverWebView setValue:@NO forKey:@"drawsBackground"];
    [self.popoverWebView loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@"tenglish://app/index.html?mode=menubar"]]];
    popVC.view = self.popoverWebView;

    self.popover = [[NSPopover alloc] init];
    self.popover.contentSize = NSMakeSize(364, 480);
    self.popover.behavior = NSPopoverBehaviorTransient;
    self.popover.contentViewController = popVC;
}

- (void)togglePopover:(id)sender {
    [self ensurePopoverCreated];
    if (self.popover.isShown) {
        [self.popover performClose:sender];
    } else if (self.statusItem.button) {
        [self.popover showRelativeToRect:self.statusItem.button.bounds
                                  ofView:self.statusItem.button
                           preferredEdge:NSRectEdgeMinY];
    }
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    self.lightMode = NO;
    self.glassMode = @"balanced";
    self.userReduceTransparency = NO;

    // Force Dock & Command-Tab switcher to render the custom T-English AppIcon immediately
    NSString *iconPath = [[NSBundle mainBundle] pathForResource:@"AppIcon" ofType:@"icns"];
    if (iconPath) {
        NSImage *dockIcon = [[NSImage alloc] initWithContentsOfFile:iconPath];
        if (dockIcon) {
            [NSApp setApplicationIconImage:dockIcon];
        }
    }

    NSString *resourceWeb = [[NSBundle mainBundle].resourcePath stringByAppendingPathComponent:@"web"];
    self.schemeHandler = [[BundleSchemeHandler alloc] init];
    self.schemeHandler.webRoot = resourceWeb;

    NSWindowStyleMask mask = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                             NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable |
                             NSWindowStyleMaskFullSizeContentView;
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 1240, 840)
                                              styleMask:mask
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];
    self.window.opaque = NO;
    self.window.backgroundColor = [NSColor clearColor];
    self.window.titlebarAppearsTransparent = YES;
    self.window.titleVisibility = NSWindowTitleHidden;
    self.window.movableByWindowBackground = YES;
    self.window.minSize = NSMakeSize(940, 640);
    [self.window center];

    NSView *root = self.window.contentView;
    root.wantsLayer = YES;
    root.layer.cornerRadius = 18.0;
    root.layer.masksToBounds = YES;

    self.vibrancy = [[NSVisualEffectView alloc] initWithFrame:root.bounds];
    self.vibrancy.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.vibrancy.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    self.vibrancy.state = NSVisualEffectStateFollowsWindowActiveState;
    [root addSubview:self.vibrancy];

    self.webView = [[WKWebView alloc] initWithFrame:root.bounds configuration:[self makeSharedWebConfig]];
    self.webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.webView.UIDelegate = self;
    [self.webView setValue:@NO forKey:@"drawsBackground"];
    [root addSubview:self.webView];

    NSURL *appUrl = [NSURL URLWithString:@"tenglish://app/index.html"];
    [self.webView loadRequest:[NSURLRequest requestWithURL:appUrl]];

    // Minimal monochrome template Menu Bar item (Popover lazy-loaded on demand)
    self.statusItem = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
    self.statusItem.button.image = [self createTemplateSquircleLogo];
    self.statusItem.button.title = @"";
    self.statusItem.button.toolTip = @"T-English — Học Tiếng Anh & Ôn Từ Vựng Nhanh";
    self.statusItem.button.target = self;
    self.statusItem.button.action = @selector(togglePopover:);

    [[[NSWorkspace sharedWorkspace] notificationCenter]
        addObserver:self
           selector:@selector(accessibilityDisplayOptionsDidChange:)
               name:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification
             object:nil];

    [[NSNotificationCenter defaultCenter]
        addObserver:self
           selector:@selector(windowOcclusionChanged:)
               name:NSWindowDidChangeOcclusionStateNotification
             object:self.window];

    [self setupMainMenu];
    [self applyVibrancyAndAppearance];
    self.mcpInboxTimer = [NSTimer scheduledTimerWithTimeInterval:2.0
                                                          target:self
                                                        selector:@selector(pollMcpInbox)
                                                        userInfo:nil
                                                         repeats:YES];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    [self.mcpInboxTimer invalidate];
    self.mcpInboxTimer = nil;
    [self dismissVocabHud];
    if (self.localVieneuTask && self.localVieneuTask.isRunning) {
        [self.localVieneuTask terminate];
    }
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    return NO;
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)flag {
    if (!flag) {
        [self.window makeKeyAndOrderFront:nil];
    }
    return YES;
}

@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        TEnglishAppDelegate *delegate = [[TEnglishAppDelegate alloc] init];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}
