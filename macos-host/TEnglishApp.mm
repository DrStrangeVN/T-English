#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <Speech/Speech.h>
#import <AVFoundation/AVFoundation.h>
#import <arpa/inet.h>
#import <dlfcn.h>
#import <errno.h>
#import <fcntl.h>
#import <poll.h>
#import <sys/socket.h>
#import <sys/stat.h>
#import <unistd.h>
#include <atomic>
#include <stdlib.h>
#include <string.h>
#include <time.h>

// Dynamic Carbon HotKey ABI declarations (links cleanly without requiring -framework Carbon in legacy test harnesses)
struct TECarbonEventTypeSpec {
    uint32_t eventClass;
    uint32_t eventKind;
};
struct TECarbonEventHotKeyID {
    uint32_t signature;
    uint32_t id;
};
typedef int32_t (*TECarbonEventHandlerProc)(void *nextHandler, void *theEvent, void *userData);
typedef void *(*TEGetAppEventTargetFn)(void);
typedef int32_t (*TEInstallEventHandlerFn)(void *target, TECarbonEventHandlerProc handler, unsigned long numTypes, const TECarbonEventTypeSpec *list, void *userData, void **outRef);
typedef int32_t (*TERemoveEventHandlerFn)(void *handlerRef);
typedef int32_t (*TERegisterEventHotKeyFn)(uint32_t keyCode, uint32_t modifiers, TECarbonEventHotKeyID hotKeyID, void *target, uint32_t options, void **outRef);
typedef int32_t (*TEUnregisterEventHotKeyFn)(void *hotKeyRef);

static const uint32_t kTEEventClassKeyboard = 0x6B657962U; // 'keyb'
static const uint32_t kTEEventHotKeyPressed = 5U;
static const uint32_t kTECmdKeyMask = 1U << 8;
static const uint32_t kTEOptionKeyMask = 1U << 11;
static const uint32_t kTEKeyCodeT = 0x11U; // kVK_ANSI_T

static BOOL IsLoopbackOrTailscaleHost(NSString *host) {
    if (!host.length) return NO;
    if ([host isEqualToString:@"127.0.0.1"] || [host isEqualToString:@"localhost"] ||
        [host isEqualToString:@"::1"] || [host isEqualToString:@"[::1]"]) return YES;
    struct in_addr address;
    return inet_pton(AF_INET, host.UTF8String ?: "", &address) == 1 &&
        (ntohl(address.s_addr) & 0xffc00000U) == 0x64400000U;
}

static BOOL IsAllowedNativeURL(NSURL *url) {
    NSString *scheme = url.scheme.lowercaseString;
    NSString *host = url.host.lowercaseString;
    if (!url || url.user.length || url.password.length ||
        (![scheme isEqualToString:@"http"] && ![scheme isEqualToString:@"https"])) return NO;
    // Loopback and Tailscale CGNAT (100.64.0.0/10) allow http or https for local AI/TTS runtimes
    if (IsLoopbackOrTailscaleHost(host)) return YES;
    // Public cloud AI APIs strictly require HTTPS
    if (![scheme isEqualToString:@"https"]) return NO;
    return [host isEqualToString:@"api.openai.com"] ||
        [host isEqualToString:@"generativelanguage.googleapis.com"] ||
        [host isEqualToString:@"api.anthropic.com"] ||
        [host isEqualToString:@"openrouter.ai"] ||
        [host isEqualToString:@"api.deepseek.com"] ||
        [host isEqualToString:@"api.groq.com"] ||
        [host isEqualToString:@"api.mistral.ai"] ||
        [host isEqualToString:@"api.x.ai"] ||
        [host isEqualToString:@"api.together.xyz"] ||
        [host isEqualToString:@"api.fireworks.ai"] ||
        [host isEqualToString:@"api.cerebras.ai"] ||
        [host isEqualToString:@"api.perplexity.ai"];
}

static BOOL IsSameOriginURL(NSURL *a, NSURL *b) {
    if (!a || !b) return NO;
    NSString *sA = a.scheme.lowercaseString ?: @"";
    NSString *sB = b.scheme.lowercaseString ?: @"";
    NSString *hA = a.host.lowercaseString ?: @"";
    NSString *hB = b.host.lowercaseString ?: @"";
    NSInteger pA = a.port ? a.port.integerValue : ([sA isEqualToString:@"https"] ? 443 : 80);
    NSInteger pB = b.port ? b.port.integerValue : ([sB isEqualToString:@"https"] ? 443 : 80);
    return [sA isEqualToString:sB] && [hA isEqualToString:hB] && pA == pB;
}

static NSInteger ValidateLoopbackPort(id rawPort, NSInteger fallback = 8766) {
    if ([rawPort isKindOfClass:[NSNumber class]]) {
        NSInteger p = [(NSNumber *)rawPort integerValue];
        if (p >= 1024 && p <= 65535) return p;
    } else if ([rawPort isKindOfClass:[NSString class]]) {
        NSInteger p = [(NSString *)rawPort integerValue];
        if (p >= 1024 && p <= 65535) return p;
    }
    return fallback;
}

static BOOL IsAllowedExternalUrl(NSURL *url) {
    if (!url || url.user.length || url.password.length) return NO;
    NSString *scheme = url.scheme.lowercaseString;
    NSString *host = url.host.lowercaseString;
    return [scheme isEqualToString:@"https"] && [host isEqualToString:@"youglish.com"];
}

static BOOL LocalVieneuPortInUse(NSInteger port = 8766) {
    NSInteger validPort = (port >= 1024 && port <= 65535) ? port : 8766;
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return YES;
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0) {
        fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    }
    struct sockaddr_in addr = {};
    addr.sin_family = AF_INET;
    addr.sin_port = htons((uint16_t)validPort);
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
    int rc = connect(fd, (struct sockaddr *)&addr, sizeof(addr));
    BOOL inUse = NO;
    if (rc == 0) {
        inUse = YES;
    } else if (errno == EINPROGRESS) {
        struct pollfd pfd = {};
        pfd.fd = fd;
        pfd.events = POLLOUT;
        if (poll(&pfd, 1, 250) > 0) {
            int soErr = 0;
            socklen_t len = sizeof(soErr);
            if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &soErr, &len) == 0 && soErr == 0) {
                inUse = YES;
            }
        }
    }
    close(fd);
    return inUse;
}

static int64_t MonotonicNowMs(void) {
    struct timespec ts = {};
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000LL);
}

static NSData *DecodeHttpChunkedBody(NSData *rawBody) {
    if (!rawBody || rawBody.length == 0) return nil;
    const uint8_t *bytes = (const uint8_t *)rawBody.bytes;
    NSUInteger len = rawBody.length;
    NSUInteger pos = 0;
    NSMutableData *decoded = [NSMutableData dataWithCapacity:len];
    while (pos < len) {
        NSUInteger lineEnd = NSNotFound;
        for (NSUInteger i = pos; i + 1 < len; i++) {
            if (bytes[i] == '\r' && bytes[i + 1] == '\n') {
                lineEnd = i;
                break;
            }
        }
        if (lineEnd == NSNotFound) return nil;
        NSUInteger sizeLen = lineEnd - pos;
        if (sizeLen == 0 || sizeLen > 64) return nil;
        char sizeBuf[68] = {};
        memcpy(sizeBuf, bytes + pos, sizeLen);
        sizeBuf[sizeLen] = '\0';
        char *semi = strchr(sizeBuf, ';');
        if (semi) *semi = '\0';
        char *startPtr = sizeBuf;
        while (*startPtr == ' ' || *startPtr == '\t') startPtr++;
        char *trimEnd = startPtr + strlen(startPtr);
        while (trimEnd > startPtr && (trimEnd[-1] == ' ' || trimEnd[-1] == '\t')) {
            *--trimEnd = '\0';
        }
        if (*startPtr == '\0' || (size_t)(trimEnd - startPtr) > 16) return nil;
        errno = 0;
        char *endPtr = nullptr;
        unsigned long long chunkSize = strtoull(startPtr, &endPtr, 16);
        if (errno == ERANGE || endPtr == startPtr || *endPtr != '\0') return nil;
        pos = lineEnd + 2;
        if (chunkSize == 0) {
            // Require terminating empty line CRLF (after zero or more trailer lines)
            while (pos + 1 < len) {
                if (bytes[pos] == '\r' && bytes[pos + 1] == '\n') {
                    return decoded;
                }
                NSUInteger trailerEnd = NSNotFound;
                for (NSUInteger i = pos; i + 1 < len; i++) {
                    if (bytes[i] == '\r' && bytes[i + 1] == '\n') {
                        trailerEnd = i;
                        break;
                    }
                }
                if (trailerEnd == NSNotFound) return nil;
                pos = trailerEnd + 2;
            }
            return nil;
        }
        if (chunkSize > (unsigned long long)(len - pos)) return nil;
        [decoded appendBytes:(bytes + pos) length:(NSUInteger)chunkSize];
        pos += (NSUInteger)chunkSize;
        if (pos + 1 < len && bytes[pos] == '\r' && bytes[pos + 1] == '\n') {
            pos += 2;
        } else {
            return nil;
        }
    }
    return nil;
}

struct LocalHttpProbeResponse {
    NSInteger statusCode;
    NSString *headersLower;
    NSData *bodyData;
};

static LocalHttpProbeResponse ProbeLocalHttpEndpoint(NSInteger port, NSString *path, int timeoutMs = 350) {
    LocalHttpProbeResponse empty = {0, @"", nil};
    if (port < 1024 || port > 65535 || !path.length) return empty;
    int64_t deadlineMs = MonotonicNowMs() + MAX(50, timeoutMs);

    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return empty;

    int one = 1;
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0) {
        fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    }

    struct sockaddr_in addr = {};
    addr.sin_family = AF_INET;
    addr.sin_port = htons((uint16_t)port);
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

    int rc = connect(fd, (struct sockaddr *)&addr, sizeof(addr));
    if (rc < 0) {
        if (errno != EINPROGRESS) {
            close(fd);
            return empty;
        }
        while (true) {
            int64_t rem = deadlineMs - MonotonicNowMs();
            if (rem <= 0) {
                close(fd);
                return empty;
            }
            struct pollfd pfd = {};
            pfd.fd = fd;
            pfd.events = POLLOUT;
            int pr = poll(&pfd, 1, (int)rem);
            if (pr < 0 && errno == EINTR) continue;
            if (pr <= 0) {
                close(fd);
                return empty;
            }
            int soErr = 0;
            socklen_t soLen = sizeof(soErr);
            if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &soErr, &soLen) != 0 || soErr != 0) {
                close(fd);
                return empty;
            }
            break;
        }
    }

    NSString *reqStr = [NSString stringWithFormat:
        @"GET %@ HTTP/1.1\r\n"
         "Host: 127.0.0.1:%ld\r\n"
         "Connection: close\r\n"
         "Accept: application/json\r\n"
         "User-Agent: T-English/6.0\r\n\r\n",
        path, (long)port];
    NSData *reqData = [reqStr dataUsingEncoding:NSUTF8StringEncoding];
    const uint8_t *reqBytes = (const uint8_t *)reqData.bytes;
    NSUInteger sentTotal = 0;
    while (sentTotal < reqData.length) {
        int64_t rem = deadlineMs - MonotonicNowMs();
        if (rem <= 0) {
            close(fd);
            return empty;
        }
        struct pollfd pfd = {};
        pfd.fd = fd;
        pfd.events = POLLOUT;
        int pr = poll(&pfd, 1, (int)rem);
        if (pr < 0 && errno == EINTR) continue;
        if (pr <= 0) {
            close(fd);
            return empty;
        }
        ssize_t n = send(fd, reqBytes + sentTotal, reqData.length - sentTotal, 0);
        if (n < 0) {
            if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
            close(fd);
            return empty;
        }
        if (n == 0) {
            close(fd);
            return empty;
        }
        sentTotal += (NSUInteger)n;
    }

    static const NSUInteger kMaxProbeBytes = 512 * 1024;
    NSMutableData *raw = [NSMutableData dataWithCapacity:4096];
    BOOL headersParsed = NO;
    NSUInteger bodyStart = 0;
    NSInteger contentLength = -1;
    BOOL isChunked = NO;
    NSString *headersLower = @"";
    NSInteger statusCode = 0;

    uint8_t buf[4096];
    while (raw.length < kMaxProbeBytes) {
        int64_t rem = deadlineMs - MonotonicNowMs();
        if (rem <= 0) break;
        struct pollfd pfd = {};
        pfd.fd = fd;
        pfd.events = POLLIN;
        int pr = poll(&pfd, 1, (int)rem);
        if (pr < 0 && errno == EINTR) continue;
        if (pr <= 0) break;

        ssize_t n = recv(fd, buf, MIN(sizeof(buf), kMaxProbeBytes - raw.length), 0);
        if (n < 0) {
            if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
            break;
        }
        if (n == 0) break;
        [raw appendBytes:buf length:(NSUInteger)n];

        if (!headersParsed) {
            const uint8_t *rb = (const uint8_t *)raw.bytes;
            NSUInteger rl = raw.length;
            NSUInteger hdrEnd = NSNotFound;
            NSUInteger sepLen = 0;
            for (NSUInteger i = 0; i + 3 < rl; i++) {
                if (rb[i] == '\r' && rb[i + 1] == '\n' && rb[i + 2] == '\r' && rb[i + 3] == '\n') {
                    hdrEnd = i;
                    sepLen = 4;
                    break;
                }
            }
            if (hdrEnd == NSNotFound) {
                for (NSUInteger i = 0; i + 1 < rl; i++) {
                    if (rb[i] == '\n' && rb[i + 1] == '\n') {
                        hdrEnd = i;
                        sepLen = 2;
                        break;
                    }
                }
            }
            if (hdrEnd != NSNotFound) {
                headersParsed = YES;
                bodyStart = hdrEnd + sepLen;
                NSString *hdrStr = [[NSString alloc] initWithBytes:rb length:hdrEnd encoding:NSISOLatin1StringEncoding] ?: @"";
                NSArray<NSString *> *lines = [hdrStr componentsSeparatedByCharactersInSet:[NSCharacterSet newlineCharacterSet]];
                if (lines.count > 0) {
                    NSString *statusLine = [lines[0] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                    if ([statusLine hasPrefix:@"HTTP/1."]) {
                        NSArray<NSString *> *parts = [statusLine componentsSeparatedByCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
                        for (NSUInteger pi = 1; pi < parts.count; pi++) {
                            if (parts[pi].length > 0) {
                                statusCode = parts[pi].integerValue;
                                break;
                            }
                        }
                    }
                }
                headersLower = hdrStr.lowercaseString;
                for (NSUInteger li = 1; li < lines.count; li++) {
                    NSString *line = [lines[li] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                    if (!line.length) continue;
                    NSRange colon = [line rangeOfString:@":"];
                    if (colon.location == NSNotFound) continue;
                    NSString *k = [[line substringToIndex:colon.location] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]].lowercaseString;
                    NSString *v = [[line substringFromIndex:colon.location + 1] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]].lowercaseString;
                    if ([k isEqualToString:@"content-length"]) {
                        char *ep = nullptr;
                        long parsedLen = strtol(v.UTF8String ?: "", &ep, 10);
                        if (ep != v.UTF8String && parsedLen >= 0) {
                            contentLength = (NSInteger)parsedLen;
                        }
                    } else if ([k isEqualToString:@"transfer-encoding"] && [v containsString:@"chunked"]) {
                        isChunked = YES;
                    }
                }
            }
        }

        if (headersParsed) {
            NSUInteger bodyRead = raw.length - bodyStart;
            if (!isChunked && contentLength >= 0 && bodyRead >= (NSUInteger)contentLength) {
                break;
            }
            if (isChunked && bodyRead >= 5) {
                const uint8_t *bb = (const uint8_t *)raw.bytes + bodyStart;
                if (memcmp(bb + bodyRead - 4, "\r\n\r\n", 4) == 0) {
                    NSData *candidate = [NSData dataWithBytesNoCopy:(void *)bb length:bodyRead freeWhenDone:NO];
                    if (DecodeHttpChunkedBody(candidate) != nil) {
                        break;
                    }
                }
            }
        }
    }
    close(fd);

    if (!headersParsed || statusCode <= 0 || bodyStart > raw.length) {
        return empty;
    }

    NSUInteger rawBodyLen = raw.length - bodyStart;
    if (!isChunked && contentLength >= 0 && rawBodyLen > (NSUInteger)contentLength) {
        rawBodyLen = (NSUInteger)contentLength;
    }
    NSData *rawBody = [NSData dataWithBytes:((const uint8_t *)raw.bytes + bodyStart) length:rawBodyLen];
    NSData *bodyData = isChunked ? DecodeHttpChunkedBody(rawBody) : rawBody;
    return {statusCode, headersLower, bodyData};
}

static BOOL IsVerifiedLocalVieneuPortWithOptions(NSInteger port, BOOL allowHealthFallback) {
    if (port < 1024 || port > 65535) return NO;
    if (!LocalVieneuPortInUse(port)) return NO;

    // 1. Primary verification: OpenAI Speech / VieNeu /v1/voices returning HTTP 200 JSON with "voices" or "data" array
    LocalHttpProbeResponse voicesResp = ProbeLocalHttpEndpoint(port, @"/v1/voices", 350);
    if (voicesResp.statusCode == 200 && voicesResp.bodyData.length > 0) {
        id parsed = [NSJSONSerialization JSONObjectWithData:voicesResp.bodyData options:0 error:nil];
        if ([parsed isKindOfClass:[NSDictionary class]]) {
            NSDictionary *dict = (NSDictionary *)parsed;
            if ([dict[@"voices"] isKindOfClass:[NSArray class]] ||
                [dict[@"data"] isKindOfClass:[NSArray class]]) {
                return YES;
            }
        }
    }

    // Strict mode (e.g. port 8000): never adopt generic Python/Django/Vite dev servers lacking /v1/voices
    // Also short-circuit immediately if the port did not return a valid HTTP status at all (non-HTTP/hung socket)
    if (!allowHealthFallback || voicesResp.statusCode == 0) {
        return NO;
    }

    if (voicesResp.statusCode == 401 || voicesResp.statusCode == 403) {
        NSString *lowerBody = voicesResp.bodyData.length
            ? ([[NSString alloc] initWithData:voicesResp.bodyData encoding:NSUTF8StringEncoding].lowercaseString ?: @"")
            : @"";
        if ([voicesResp.headersLower containsString:@"x-vieneu"] || [lowerBody containsString:@"vieneu"]) {
            return YES;
        }
    }

    // 2. Fallback for dedicated VieNeu ports (8765 HA Coordinator / 8766 Direct): /health returning 200 or 401 JSON
    LocalHttpProbeResponse healthResp = ProbeLocalHttpEndpoint(port, @"/health", 350);
    if ((healthResp.statusCode == 200 || healthResp.statusCode == 401) && healthResp.bodyData.length > 0) {
        id parsed = [NSJSONSerialization JSONObjectWithData:healthResp.bodyData options:0 error:nil];
        NSString *lowerBody = [[NSString alloc] initWithData:healthResp.bodyData encoding:NSUTF8StringEncoding].lowercaseString ?: @"";
        BOOL hasVieneuHeader = [healthResp.headersLower containsString:@"x-vieneu"];
        if ([parsed isKindOfClass:[NSDictionary class]]) {
            NSDictionary *dict = (NSDictionary *)parsed;
            if (healthResp.statusCode == 200) {
                BOOL hasNonEmptyStatus = [dict[@"status"] isKindOfClass:[NSString class]] &&
                    [((NSString *)dict[@"status"]) stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]].length > 0;
                BOOL hasValidKey =
                    (dict[@"vieneu"] != nil && dict[@"vieneu"] != [NSNull null]) ||
                    (dict[@"tts"] != nil && dict[@"tts"] != [NSNull null]) ||
                    hasNonEmptyStatus ||
                    (dict[@"coordinator"] != nil && dict[@"coordinator"] != [NSNull null]) ||
                    (dict[@"workers"] != nil && dict[@"workers"] != [NSNull null]) ||
                    [dict[@"sample_rate"] isKindOfClass:[NSNumber class]];
                if (hasValidKey ||
                    [lowerBody containsString:@"vieneu"] || [lowerBody containsString:@"tts"]) {
                    return YES;
                }
            } else {
                if (hasVieneuHeader ||
                    [lowerBody containsString:@"vieneu"] ||
                    [lowerBody containsString:@"tts"] ||
                    [lowerBody containsString:@"coordinator"]) {
                    return YES;
                }
            }
        } else if (hasVieneuHeader || [lowerBody containsString:@"vieneu"]) {
            return YES;
        }
    }
    return NO;
}

static BOOL IsVerifiedLocalVieneuPort(NSInteger port) {
    return IsVerifiedLocalVieneuPortWithOptions(port, port == 8765 || port == 8766);
}

static double EstimateNativePitchHz(const float *samples, AVAudioFrameCount count, double sampleRate) {
    if (!samples || count < 256 || sampleRate < 8000.0) return 0.0;
    AVAudioFrameCount n = MIN(count, (AVAudioFrameCount)1024);
    double energy = 0.0;
    for (AVAudioFrameCount i = 0; i < n; i++) {
        energy += (double)samples[i] * (double)samples[i];
    }
    if (energy < 1e-4) return 0.0;
    AVAudioFrameCount minLag = (AVAudioFrameCount)MAX(16.0, floor(sampleRate / 400.0));
    AVAudioFrameCount maxLag = (AVAudioFrameCount)MIN((double)(n / 2), ceil(sampleRate / 75.0));
    if (maxLag <= minLag) return 0.0;

    double bestCorr = 0.0;
    AVAudioFrameCount bestLag = 0;
    for (AVAudioFrameCount lag = minLag; lag <= maxLag; lag++) {
        double corr = 0.0;
        double e1 = 0.0;
        double e2 = 0.0;
        for (AVAudioFrameCount i = 0; i + lag < n; i++) {
            double a = samples[i];
            double b = samples[i + lag];
            corr += a * b;
            e1 += a * a;
            e2 += b * b;
        }
        double denom = sqrt(e1 * e2);
        if (denom > 1e-6) {
            double norm = corr / denom;
            if (norm > bestCorr) {
                bestCorr = norm;
                bestLag = lag;
            }
        }
    }
    if (bestLag == 0 || bestCorr < 0.35) return 0.0;
    double hz = sampleRate / (double)bestLag;
    return (hz >= 75.0 && hz <= 420.0) ? hz : 0.0;
}

static NSData *BuildMonoPcm16WavData(NSData *pcm16, uint32_t sampleRate) {
    if (!pcm16 || pcm16.length == 0) return nil;
    uint32_t dataBytes = (uint32_t)pcm16.length;
    uint32_t riffSize = 36 + dataBytes;
    uint32_t sr = sampleRate > 0 ? sampleRate : 16000;
    uint32_t byteRate = sr * 2;
    uint16_t audioFmt = 1;
    uint16_t channels = 1;
    uint16_t blockAlign = 2;
    uint16_t bitsPerSample = 16;
    uint32_t fmtChunkSize = 16;

    NSMutableData *wav = [NSMutableData dataWithCapacity:44 + dataBytes];
    [wav appendBytes:"RIFF" length:4];
    [wav appendBytes:&riffSize length:4];
    [wav appendBytes:"WAVE" length:4];
    [wav appendBytes:"fmt " length:4];
    [wav appendBytes:&fmtChunkSize length:4];
    [wav appendBytes:&audioFmt length:2];
    [wav appendBytes:&channels length:2];
    [wav appendBytes:&sr length:4];
    [wav appendBytes:&byteRate length:4];
    [wav appendBytes:&blockAlign length:2];
    [wav appendBytes:&bitsPerSample length:2];
    [wav appendBytes:"data" length:4];
    [wav appendBytes:&dataBytes length:4];
    [wav appendData:pcm16];
    return wav;
}

static NSUInteger FindValidUtf8PrefixLength(const uint8_t *bytes, NSUInteger length) {
    if (length == 0) return 0;
    NSUInteger back = 0;
    while (back < 3 && back < length && (bytes[length - 1 - back] & 0xC0) == 0x80) {
        back += 1;
    }
    if (back == length) return 0;
    uint8_t lead = bytes[length - 1 - back];
    NSUInteger expected = 1;
    if ((lead & 0x80) == 0x00) expected = 1;
    else if ((lead & 0xE0) == 0xC0) expected = 2;
    else if ((lead & 0xF0) == 0xE0) expected = 3;
    else if ((lead & 0xF8) == 0xF0) expected = 4;
    else return length; // invalid lead byte, let UTF-8 decoder handle replacement
    NSUInteger have = back + 1;
    return have < expected ? (length - have) : length;
}

static NSString *DecodeUtf8Lossy(const uint8_t *bytes, NSUInteger length) {
    if (!bytes || length == 0) return @"";
    NSString *strict = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
    if (strict) return strict;
    NSMutableString *out = [NSMutableString stringWithCapacity:length];
    NSUInteger i = 0;
    while (i < length) {
        uint8_t b0 = bytes[i];
        NSUInteger seqLen = 0;
        if ((b0 & 0x80) == 0x00) seqLen = 1;
        else if ((b0 & 0xE0) == 0xC0) seqLen = 2;
        else if ((b0 & 0xF0) == 0xE0) seqLen = 3;
        else if ((b0 & 0xF8) == 0xF0) seqLen = 4;
        if (seqLen > 0 && i + seqLen <= length) {
            NSString *piece = [[NSString alloc] initWithBytes:bytes + i length:seqLen encoding:NSUTF8StringEncoding];
            if (piece) {
                [out appendString:piece];
                i += seqLen;
                continue;
            }
        }
        [out appendString:@"\uFFFD"];
        i += 1;
    }
    return out;
}

static NSTimeInterval StatAgeSeconds(const struct stat *st) {
    NSTimeInterval modSec = (NSTimeInterval)st->st_mtimespec.tv_sec + ((NSTimeInterval)st->st_mtimespec.tv_nsec / 1e9);
    NSTimeInterval nowSec = [[NSDate date] timeIntervalSince1970];
    return nowSec - modSec;
}

static BOOL TryReapStaleMcpLock(NSString *lockPath, NSTimeInterval staleSec, NSString *lockToken) {
    NSString *reapPath = [lockPath stringByAppendingString:@".reap"];
    int reapFd = open(reapPath.fileSystemRepresentation, O_CREAT | O_EXCL | O_WRONLY, 0600);
    if (reapFd < 0) {
        if (errno == EEXIST) {
            struct stat reapSt;
            if (stat(reapPath.fileSystemRepresentation, &reapSt) == 0 && StatAgeSeconds(&reapSt) > staleSec) {
                unlink(reapPath.fileSystemRepresentation);
            }
        }
        return NO;
    }
    NSData *tokData = [lockToken dataUsingEncoding:NSUTF8StringEncoding];
    if (tokData.length > 0) {
        (void)write(reapFd, tokData.bytes, tokData.length);
    }
    close(reapFd);

    BOOL reaped = NO;
    struct stat lockSt;
    if (stat(lockPath.fileSystemRepresentation, &lockSt) == 0 && StatAgeSeconds(&lockSt) > staleSec) {
        reaped = (unlink(lockPath.fileSystemRepresentation) == 0);
    }

    NSString *reapContent = [NSString stringWithContentsOfFile:reapPath encoding:NSUTF8StringEncoding error:nil];
    if ([reapContent isEqualToString:lockToken]) {
        unlink(reapPath.fileSystemRepresentation);
    }
    return reaped;
}

static BOOL AcquireMcpStateLock(NSString *dir, NSTimeInterval maxWait, NSTimeInterval staleSec, NSString * __autoreleasing *outToken) {
    NSFileManager *fm = [NSFileManager defaultManager];
    if (![fm fileExistsAtPath:dir]) {
        [fm createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
    }
    NSString *lockPath = [dir stringByAppendingPathComponent:@"mcp-state.lock"];
    NSTimeInterval cappedWait = MIN(2.5, MAX(0.05, maxWait));
    NSTimeInterval deadline = [[NSDate date] timeIntervalSince1970] + cappedWait;
    NSString *token = [NSString stringWithFormat:@"%d-%lld-%@",
        (int)getpid(),
        (long long)([[NSDate date] timeIntervalSince1970] * 1000.0),
        [[NSUUID UUID] UUIDString]];

    while (YES) {
        int fd = open(lockPath.fileSystemRepresentation, O_CREAT | O_EXCL | O_WRONLY, 0600);
        if (fd >= 0) {
            NSString *body = [NSString stringWithFormat:@"{\"pid\":%d,\"token\":\"%@\",\"createdAt\":%lld}",
                (int)getpid(), token, (long long)([[NSDate date] timeIntervalSince1970] * 1000.0)];
            NSData *bytes = [body dataUsingEncoding:NSUTF8StringEncoding];
            if (bytes.length > 0) {
                (void)write(fd, bytes.bytes, bytes.length);
            }
            close(fd);
            if (outToken) *outToken = token;
            return YES;
        }
        if (errno != EEXIST) {
            return NO;
        }
        struct stat st;
        if (stat(lockPath.fileSystemRepresentation, &st) == 0) {
            if (StatAgeSeconds(&st) > staleSec) {
                if (TryReapStaleMcpLock(lockPath, staleSec, token)) {
                    continue;
                }
            }
        } else {
            continue;
        }
        if ([[NSDate date] timeIntervalSince1970] >= deadline) {
            return NO;
        }
        usleep(8000);
    }
}

static void ReleaseMcpStateLock(NSString *dir, NSString *token) {
    if (!dir.length || !token.length) return;
    NSString *lockPath = [dir stringByAppendingPathComponent:@"mcp-state.lock"];
    NSString *content = [NSString stringWithContentsOfFile:lockPath encoding:NSUTF8StringEncoding error:nil];
    if (content && [content containsString:token]) {
        unlink(lockPath.fileSystemRepresentation);
    }
}

static double ExtractUpdatedAtFromJsonData(NSData *data) {
    if (!data || data.length == 0) return 0.0;
    id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![parsed isKindOfClass:[NSDictionary class]]) return 0.0;
    NSDictionary *root = (NSDictionary *)parsed;
    double best = 0.0;
    if ([root[@"updatedAt"] isKindOfClass:[NSNumber class]]) {
        best = MAX(best, [root[@"updatedAt"] doubleValue]);
    }
    if ([root[@"data"] isKindOfClass:[NSDictionary class]]) {
        NSDictionary *nested = (NSDictionary *)root[@"data"];
        if ([nested[@"updatedAt"] isKindOfClass:[NSNumber class]]) {
            best = MAX(best, [nested[@"updatedAt"] doubleValue]);
        }
    }
    return best;
}

static BOOL HasPendingMcpInboxFiles(NSString *dir) {
    NSFileManager *fm = [NSFileManager defaultManager];
    NSString *inboxDir = [dir stringByAppendingPathComponent:@"mcp-inbox"];
    if (![fm fileExistsAtPath:inboxDir]) return NO;
    for (NSString *fname in [fm contentsOfDirectoryAtPath:inboxDir error:nil]) {
        if ([fname hasSuffix:@".json"] && ![fname hasSuffix:@".tmp"]) {
            return YES;
        }
    }
    return NO;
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
    if ([ext isEqualToString:@"jpg"] || [ext isEqualToString:@"jpeg"]) return @"image/jpeg";
    if ([ext isEqualToString:@"webp"]) return @"image/webp";
    if ([ext isEqualToString:@"woff2"]) return @"font/woff2";
    if ([ext isEqualToString:@"mp3"]) return @"audio/mpeg";
    if ([ext isEqualToString:@"wav"]) return @"audio/wav";
    if ([ext isEqualToString:@"ogg"]) return @"audio/ogg";
    if ([ext isEqualToString:@"m4a"]) return @"audio/mp4";
    if ([ext isEqualToString:@"mp4"]) return @"video/mp4";
    if ([ext isEqualToString:@"webm"]) return @"video/webm";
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

    NSMutableDictionary *headers = [@{
        @"Content-Type": [self mimeTypeForPath:canonicalTarget],
        @"Access-Control-Allow-Origin": @"tenglish://app",
        @"Cache-Control": @"no-cache",
        @"X-Content-Type-Options": @"nosniff"
    } mutableCopy];
    if ([canonicalTarget.pathExtension.lowercaseString isEqualToString:@"html"]) {
        headers[@"Content-Security-Policy"] =
            @"default-src 'self' tenglish:; "
            @"script-src 'self' tenglish:; "
            @"style-src 'self' 'unsafe-inline' tenglish:; "
            @"img-src 'self' data: blob: tenglish:; "
            @"media-src 'self' data: blob: tenglish:; "
            @"font-src 'self' data: tenglish:; "
            @"connect-src 'self' tenglish: http://127.0.0.1:* http://localhost:* https://api.openai.com https://generativelanguage.googleapis.com https://api.anthropic.com https://openrouter.ai https://api.deepseek.com https://api.groq.com https://api.mistral.ai https://api.x.ai https://api.together.xyz https://api.fireworks.ai https://api.cerebras.ai https://api.perplexity.ai; "
            @"object-src 'none'; base-uri 'self'; frame-ancestors 'none';";
    }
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

@interface TEnglishAppDelegate : NSObject <NSApplicationDelegate, WKScriptMessageHandler, WKUIDelegate, WKNavigationDelegate, NSURLSessionDataDelegate>
@property (nonatomic, strong) NSWindow *window;
@property (nonatomic, strong) NSVisualEffectView *vibrancy;
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, strong) NSStatusItem *statusItem;
@property (nonatomic, strong) NSPopover *popover;
@property (nonatomic, strong) WKWebView *popoverWebView;
@property (nonatomic, strong) BundleSchemeHandler *schemeHandler;
@property (nonatomic, strong) NSTask *localVieneuTask;
@property (nonatomic, assign) NSInteger localVieneuPort;
@property (nonatomic, assign) NSInteger detectedVieneuPort;
@property (nonatomic, assign) NSInteger emittedVieneuPort;
@property (nonatomic, strong) NSMutableArray<NSString *> *vieneuStderrLines;
@property (nonatomic, strong) NSPipe *vieneuStderrPipe;
@property (nonatomic, strong) VocabHudPanel *vocabHudPanel;
@property (nonatomic, strong) NSTimer *vocabHudTimer;
@property (nonatomic, strong) NSTimer *mcpInboxTimer;
@property (nonatomic, strong) dispatch_queue_t mcpQueue;
@property (nonatomic, assign) BOOL mcpWebReady;
@property (nonatomic, strong) NSMutableSet<NSString *> *inFlightInboxFiles;
@property (nonatomic, strong) dispatch_source_t inboxWatcher;
@property (nonatomic, assign) int inboxWatcherFd;
@property (nonatomic, assign) NSTimeInterval vocabHudRemaining;
@property (nonatomic, strong) NSTextField *hudMeaningField;
@property (nonatomic, strong) NSTextField *hudExampleField;
@property (nonatomic, strong) NSTextField *hudFeedbackBanner;
@property (nonatomic, strong) NSMutableArray<NSButton *> *hudQuizButtons;
@property (nonatomic, assign) BOOL hudActed;
@property (nonatomic, copy) NSString *activeHudCardId;
@property (nonatomic, strong) NSArray<NSDictionary *> *activeHudQuizChoices;
@property (nonatomic, strong) SFSpeechRecognizer *speechRecognizer;
@property (nonatomic, strong) AVAudioEngine *audioEngine;
@property (nonatomic, strong) SFSpeechAudioBufferRecognitionRequest *speechRequest;
@property (nonatomic, strong) SFSpeechRecognitionTask *speechTask;
@property (nonatomic, weak) WKWebView *speechSourceWebView;
@property (nonatomic, copy) NSString *activeSpeechSessionId;
@property (nonatomic, copy) NSString *pendingSpeechSessionId;
@property (nonatomic, assign) BOOL speechActive;
@property (nonatomic, assign) BOOL speechStopping;
@property (nonatomic, strong) id speechPcmLock;
@property (nonatomic, strong) NSMutableData *speechPcm16Data;
@property (nonatomic, assign) uint32_t speechPcmSampleRate;
@property (nonatomic, assign) BOOL lightMode;
@property (nonatomic, copy) NSString *glassMode;
@property (nonatomic, assign) BOOL userReduceTransparency;
@property (nonatomic, strong) NSMutableDictionary<NSValue *, NSMutableDictionary *> *httpTaskMeta;
@property (nonatomic, strong) NSMutableDictionary<NSString *, NSURLSessionDataTask *> *streamTasksById;
@property (nonatomic, strong) NSDictionary *pendingDeepLink;
@property (nonatomic, assign) BOOL globalHotkeyEnabled;
@property (nonatomic, assign) BOOL globalHotkeyRegistered;
@end

static int32_t TEnglishGlobalHotKeyCallback(void *nextHandler, void *theEvent, void *userData);

@implementation TEnglishAppDelegate {
    std::atomic<uint64_t> _mcpSyncSeq;
    std::atomic<uint64_t> _speechGen;
    std::atomic<int64_t> _speechTotalBuffers;
    std::atomic<int64_t> _speechSilentBuffers;
    std::atomic<double> _lastRmsEmitTime;
    void *_carbonHandle;
    void *_globalHotKeyRef;
    void *_globalHotKeyHandlerRef;
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _mcpSyncSeq.store(0, std::memory_order_relaxed);
        _speechGen.store(0, std::memory_order_relaxed);
        _speechTotalBuffers.store(0, std::memory_order_relaxed);
        _speechSilentBuffers.store(0, std::memory_order_relaxed);
        _lastRmsEmitTime.store(0.0, std::memory_order_relaxed);
        _inboxWatcherFd = -1;
        _localVieneuPort = 8766;
        _detectedVieneuPort = 0;
        _emittedVieneuPort = 0;
        _vieneuStderrLines = [NSMutableArray array];
        _speechPcmLock = [[NSObject alloc] init];
        _speechStopping = NO;
        _httpTaskMeta = [NSMutableDictionary dictionary];
        _streamTasksById = [NSMutableDictionary dictionary];
        _hudQuizButtons = [NSMutableArray array];
        _globalHotkeyEnabled = YES;
        _globalHotkeyRegistered = NO;
        _carbonHandle = nullptr;
        _globalHotKeyRef = nullptr;
        _globalHotKeyHandlerRef = nullptr;
    }
    return self;
}

- (void)handleGlobalHotkeyPressed {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self.statusItem.button) {
            [self togglePopover:nil];
            [NSApp activateIgnoringOtherApps:YES];
        } else if (self.window) {
            [self.window makeKeyAndOrderFront:nil];
            [NSApp activateIgnoringOtherApps:YES];
        }
    });
}

- (BOOL)registerGlobalHotkey {
    if (self.globalHotkeyRegistered) return YES;
    if (!_carbonHandle) {
        _carbonHandle = dlopen("/System/Library/Frameworks/Carbon.framework/Carbon", RTLD_LAZY);
    }
    if (!_carbonHandle) return NO;

    auto getTarget = (TEGetAppEventTargetFn)dlsym(_carbonHandle, "GetApplicationEventTarget");
    auto installHandler = (TEInstallEventHandlerFn)dlsym(_carbonHandle, "InstallEventHandler");
    auto registerKey = (TERegisterEventHotKeyFn)dlsym(_carbonHandle, "RegisterEventHotKey");
    if (!getTarget || !installHandler || !registerKey) return NO;

    void *appTarget = getTarget();
    if (!appTarget) return NO;

    TECarbonEventTypeSpec spec = { kTEEventClassKeyboard, kTEEventHotKeyPressed };
    int32_t hStatus = installHandler(appTarget, TEnglishGlobalHotKeyCallback, 1, &spec, (__bridge void *)self, &_globalHotKeyHandlerRef);
    if (hStatus != 0) {
        _globalHotKeyHandlerRef = nullptr;
        return NO;
    }

    TECarbonEventHotKeyID hkId = { 0x54454E47U, 1U }; // 'TENG'
    int32_t kStatus = registerKey(kTEKeyCodeT, kTECmdKeyMask | kTEOptionKeyMask, hkId, appTarget, 0, &_globalHotKeyRef);
    if (kStatus != 0) {
        auto removeHandler = (TERemoveEventHandlerFn)dlsym(_carbonHandle, "RemoveEventHandler");
        if (removeHandler && _globalHotKeyHandlerRef) {
            removeHandler(_globalHotKeyHandlerRef);
        }
        _globalHotKeyHandlerRef = nullptr;
        _globalHotKeyRef = nullptr;
        return NO;
    }
    self.globalHotkeyRegistered = YES;
    return YES;
}

- (void)unregisterGlobalHotkey {
    if (_carbonHandle) {
        if (_globalHotKeyRef) {
            auto unregisterKey = (TEUnregisterEventHotKeyFn)dlsym(_carbonHandle, "UnregisterEventHotKey");
            if (unregisterKey) unregisterKey(_globalHotKeyRef);
            _globalHotKeyRef = nullptr;
        }
        if (_globalHotKeyHandlerRef) {
            auto removeHandler = (TERemoveEventHandlerFn)dlsym(_carbonHandle, "RemoveEventHandler");
            if (removeHandler) removeHandler(_globalHotKeyHandlerRef);
            _globalHotKeyHandlerRef = nullptr;
        }
    }
    self.globalHotkeyRegistered = NO;
}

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

- (void)syncAppearanceJsToWebView:(WKWebView *)targetWebView {
    if (!targetWebView) return;
    BOOL sysReduce = [NSWorkspace sharedWorkspace].accessibilityDisplayShouldReduceTransparency;
    BOOL effectiveReduce = sysReduce || self.userReduceTransparency;
    NSString *js = [NSString stringWithFormat:
        @"if(document.body){document.body.classList.toggle('reduce-transparency', %@);document.body.classList.toggle('light', %@);}",
        effectiveReduce ? @"true" : @"false",
        self.lightMode ? @"true" : @"false"];
    [targetWebView evaluateJavaScript:js completionHandler:nil];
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

    [self syncAppearanceJsToWebView:self.webView];
    if (self.popoverWebView) {
        [self syncAppearanceJsToWebView:self.popoverWebView];
    }
}

// WKNavigationDelegate & WKUIDelegate security hardening: allow only internal tenglish:// or allowlisted external links
- (void)webView:(WKWebView *)webView
    decidePolicyForNavigationAction:(WKNavigationAction *)navigationAction
                    decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *url = navigationAction.request.URL;
    NSString *scheme = url.scheme.lowercaseString;
    if ([scheme isEqualToString:@"tenglish"]) {
        decisionHandler(WKNavigationActionPolicyAllow);
        return;
    }
    if (navigationAction.targetFrame && !navigationAction.targetFrame.isMainFrame &&
        [url.absoluteString isEqualToString:@"about:blank"]) {
        decisionHandler(WKNavigationActionPolicyAllow);
        return;
    }
    if (IsAllowedExternalUrl(url)) {
        [[NSWorkspace sharedWorkspace] openURL:url];
    }
    decisionHandler(WKNavigationActionPolicyCancel);
}

- (WKWebView *)webView:(WKWebView *)webView
 createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
            forNavigationAction:(WKNavigationAction *)navigationAction
                 windowFeatures:(WKWindowFeatures *)windowFeatures {
    NSURL *url = navigationAction.request.URL;
    if (IsAllowedExternalUrl(url)) {
        [[NSWorkspace sharedWorkspace] openURL:url];
    }
    return nil;
}

- (void)emitDetectedVieneuIfReady {
    if (self.mcpWebReady && self.webView && self.detectedVieneuPort > 0 && self.emittedVieneuPort != self.detectedVieneuPort) {
        NSInteger portToEmit = self.detectedVieneuPort;
        self.emittedVieneuPort = portToEmit;
        [self dispatchEventName:@"tenglish-vieneu-discovered"
                        payload:@{
                            @"port": @(portToEmit),
                            @"url": [NSString stringWithFormat:@"http://127.0.0.1:%ld", (long)portToEmit]
                        }
                      toWebView:self.webView];
    }
}

- (void)webView:(WKWebView *)webView didStartProvisionalNavigation:(WKNavigation *)navigation {
    if (webView == self.webView) {
        self.mcpWebReady = NO;
        self.emittedVieneuPort = 0;
    }
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    [self syncAppearanceJsToWebView:webView];
    if (webView == self.webView) {
        [self emitDetectedVieneuIfReady];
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
    if (!IsAllowedNativeURL(request.URL)) {
        completionHandler(nil);
        return;
    }
    NSURL *previousUrl = response.URL ?: task.originalRequest.URL;
    if (previousUrl && !IsSameOriginURL(previousUrl, request.URL)) {
        NSMutableURLRequest *sanitized = [request mutableCopy];
        NSArray<NSString *> *headerKeys = [sanitized.allHTTPHeaderFields.allKeys copy];
        for (NSString *k in headerKeys) {
            NSString *low = k.lowercaseString;
            if ([low isEqualToString:@"authorization"] ||
                [low isEqualToString:@"x-api-key"] ||
                [low isEqualToString:@"x-vieneu-studio-token"] ||
                [low isEqualToString:@"x-goog-api-key"]) {
                [sanitized setValue:nil forHTTPHeaderField:k];
            }
        }
        completionHandler(sanitized);
        return;
    }
    completionHandler(request);
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)dataTask
    didReceiveResponse:(NSURLResponse *)response
     completionHandler:(void (^)(NSURLSessionResponseDisposition))completionHandler {
    NSValue *taskKey = [NSValue valueWithPointer:(__bridge const void *)dataTask];
    NSMutableDictionary *meta = nil;
    @synchronized (self) {
        meta = self.httpTaskMeta[taskKey];
    }
    if (!meta) {
        completionHandler(NSURLSessionResponseAllow);
        return;
    }
    NSHTTPURLResponse *httpResp = [response isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)response : nil;
    NSInteger status = httpResp ? httpResp.statusCode : 0;
    BOOL ok = (status >= 200 && status < 300);
    NSString *contentType = httpResp.MIMEType.lowercaseString ?: @"application/octet-stream";
    BOOL isStream = [meta[@"isStream"] boolValue];
    BOOL isBinaryOrAudio = !isStream && ([contentType hasPrefix:@"audio/"] || [contentType isEqualToString:@"application/octet-stream"]);
    NSUInteger maxBytes = isBinaryOrAudio ? (16 * 1024 * 1024) : (4 * 1024 * 1024);

    @synchronized (self) {
        meta[@"httpResponse"] = httpResp ?: [NSNull null];
        meta[@"maxBytes"] = @(maxBytes);
        meta[@"contentType"] = contentType;
        meta[@"status"] = @(status);
        meta[@"ok"] = @(ok);
    }

    if (response.expectedContentLength > 0 && (NSUInteger)response.expectedContentLength > maxBytes) {
        @synchronized (self) {
            meta[@"tooLarge"] = @YES;
        }
        completionHandler(NSURLSessionResponseCancel);
        return;
    }

    if (isStream) {
        NSString *requestId = meta[@"requestId"] ?: @"";
        WKWebView *targetWv = [meta[@"sourceWebView"] isKindOfClass:[WKWebView class]] ? meta[@"sourceWebView"] : nil;
        [self dispatchEventName:@"tenglish-http-stream"
                        payload:@{
                            @"requestId": requestId,
                            @"type": @"start",
                            @"ok": @(ok),
                            @"status": @(status),
                            @"contentType": contentType
                        }
                      toWebView:targetWv];
    }

    completionHandler(NSURLSessionResponseAllow);
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)dataTask didReceiveData:(NSData *)data {
    if (!data || data.length == 0) return;
    NSValue *taskKey = [NSValue valueWithPointer:(__bridge const void *)dataTask];
    NSMutableDictionary *meta = nil;
    BOOL isStream = NO;
    BOOL exceeded = NO;
    NSString *chunkText = nil;
    NSString *requestId = @"";
    WKWebView *targetWv = nil;

    @synchronized (self) {
        meta = self.httpTaskMeta[taskKey];
        if (!meta) return;
        NSUInteger maxBytes = [meta[@"maxBytes"] unsignedIntegerValue] ?: (4 * 1024 * 1024);
        NSUInteger totalBytes = [meta[@"totalBytes"] unsignedIntegerValue] + data.length;
        meta[@"totalBytes"] = @(totalBytes);
        if (totalBytes > maxBytes) {
            meta[@"tooLarge"] = @YES;
            exceeded = YES;
        } else {
            isStream = [meta[@"isStream"] boolValue];
            requestId = meta[@"requestId"] ?: @"";
            targetWv = [meta[@"sourceWebView"] isKindOfClass:[WKWebView class]] ? meta[@"sourceWebView"] : nil;
            if (isStream) {
                NSMutableData *pending = meta[@"pendingUtf8"];
                [pending appendData:data];
                NSUInteger validLen = FindValidUtf8PrefixLength((const uint8_t *)pending.bytes, pending.length);
                if (validLen > 0) {
                    chunkText = DecodeUtf8Lossy((const uint8_t *)pending.bytes, validLen);
                    [pending replaceBytesInRange:NSMakeRange(0, validLen) withBytes:nullptr length:0];
                }
            } else {
                NSMutableData *buf = meta[@"buffer"];
                [buf appendData:data];
            }
        }
    }

    if (exceeded) {
        [dataTask cancel];
        return;
    }
    if (isStream && chunkText.length > 0) {
        [self dispatchEventName:@"tenglish-http-stream"
                        payload:@{
                            @"requestId": requestId,
                            @"type": @"chunk",
                            @"text": chunkText
                        }
                      toWebView:targetWv];
    }
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    NSValue *taskKey = [NSValue valueWithPointer:(__bridge const void *)task];
    NSMutableDictionary *meta = nil;
    @synchronized (self) {
        meta = self.httpTaskMeta[taskKey];
        if (meta) {
            [self.httpTaskMeta removeObjectForKey:taskKey];
            NSString *rid = meta[@"requestId"];
            if (rid.length > 0 && self.streamTasksById[rid] == task) {
                [self.streamTasksById removeObjectForKey:rid];
            }
        }
    }
    if (!meta) return;

    NSString *requestId = meta[@"requestId"] ?: @"";
    NSString *eventName = meta[@"eventName"] ?: @"tenglish-http-response";
    WKWebView *targetWv = [meta[@"sourceWebView"] isKindOfClass:[WKWebView class]] ? meta[@"sourceWebView"] : nil;
    BOOL tooLarge = [meta[@"tooLarge"] boolValue];
    BOOL isStream = [meta[@"isStream"] boolValue];
    NSHTTPURLResponse *httpResp = [meta[@"httpResponse"] isKindOfClass:[NSHTTPURLResponse class]] ? meta[@"httpResponse"] : nil;

    if (isStream) {
        NSMutableData *pending = meta[@"pendingUtf8"];
        if (!error && !tooLarge && pending.length > 0) {
            NSString *tail = DecodeUtf8Lossy((const uint8_t *)pending.bytes, pending.length);
            if (tail.length > 0) {
                [self dispatchEventName:@"tenglish-http-stream"
                                payload:@{@"requestId": requestId, @"type": @"chunk", @"text": tail}
                              toWebView:targetWv];
            }
        }
        NSInteger status = tooLarge ? 413 : (httpResp ? httpResp.statusCode : 0);
        BOOL ok = !tooLarge && !error && (status >= 200 && status < 300);
        NSString *errMsg = tooLarge
            ? @"Stream response exceeded 4MB safety limit"
            : (error ? error.localizedDescription : @"");
        [self dispatchEventName:@"tenglish-http-stream"
                        payload:@{
                            @"requestId": requestId,
                            @"type": @"done",
                            @"ok": @(ok),
                            @"status": @(status),
                            @"error": errMsg
                        }
                      toWebView:targetWv];
        return;
    }

    if (tooLarge) {
        [self dispatchEventName:eventName payload:@{
            @"requestId": requestId,
            @"ok": @NO,
            @"status": @413,
            @"error": @"Response body exceeded size limit"
        } toWebView:targetWv];
        return;
    }

    if (error || !httpResp) {
        [self dispatchEventName:eventName payload:@{
            @"requestId": requestId,
            @"ok": @NO,
            @"status": @0,
            @"error": error ? error.localizedDescription : @"Connection failed"
        } toWebView:targetWv];
        return;
    }

    NSInteger status = httpResp.statusCode;
    BOOL ok = (status >= 200 && status < 300);
    NSString *contentType = httpResp.MIMEType ?: @"application/octet-stream";
    NSString *sampleRateHeader = [httpResp valueForHTTPHeaderField:@"X-Sample-Rate"];
    NSString *ignoredHeader = [httpResp valueForHTTPHeaderField:@"X-VieNeu-Ignored"] ?: @"";
    NSInteger sampleRate = sampleRateHeader ? [sampleRateHeader integerValue] : 48000;
    NSData *buf = meta[@"buffer"];
    NSString *b64 = buf ? [buf base64EncodedStringWithOptions:0] : @"";

    [self dispatchEventName:eventName payload:@{
        @"requestId": requestId,
        @"ok": @(ok),
        @"status": @(status),
        @"contentType": contentType,
        @"vieneuIgnored": ignoredHeader,
        @"sampleRate": @(sampleRate > 0 ? sampleRate : 48000),
        @"bodyBase64": b64
    } toWebView:targetWv];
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

- (NSMutableSet<NSString *> *)ensureInFlightInboxFiles {
    if (!self.inFlightInboxFiles) {
        self.inFlightInboxFiles = [NSMutableSet set];
    }
    return self.inFlightInboxFiles;
}

- (void)handleSyncMcpState:(NSDictionary *)dict {
    NSString *content = [dict[@"content"] isKindOfClass:[NSString class]] ? dict[@"content"] : nil;
    if (!content || content.length == 0) return;
    NSData *data = [content dataUsingEncoding:NSUTF8StringEncoding];
    if (!data || data.length == 0 || data.length > 8 * 1024 * 1024) return;

    NSString *dir = [self mcpDataDirectory];
    uint64_t seq = _mcpSyncSeq.fetch_add(1, std::memory_order_acq_rel) + 1;
    dispatch_async([self ensureMcpQueue], ^{
        // Coalesce superseded rapid sync requests
        if (seq != self->_mcpSyncSeq.load(std::memory_order_acquire)) return;

        NSFileManager *fm = [NSFileManager defaultManager];
        if (![fm fileExistsAtPath:dir]) {
            [fm createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
        }

        NSString *lockToken = nil;
        if (!AcquireMcpStateLock(dir, 2.5, 15.0, &lockToken)) {
            return;
        }

        BOOL shouldPollInstead = NO;
        @try {
            if (HasPendingMcpInboxFiles(dir)) {
                shouldPollInstead = YES;
            } else {
                NSString *statePath = [dir stringByAppendingPathComponent:@"mcp-state.json"];
                if ([fm fileExistsAtPath:statePath]) {
                    NSData *diskData = [NSData dataWithContentsOfFile:statePath];
                    double diskUpdatedAt = ExtractUpdatedAtFromJsonData(diskData);
                    double incomingUpdatedAt = ExtractUpdatedAtFromJsonData(data);
                    if (diskUpdatedAt > 0.0 && diskUpdatedAt > incomingUpdatedAt) {
                        shouldPollInstead = YES;
                    }
                }
                if (!shouldPollInstead) {
                    [data writeToFile:statePath atomically:YES];
                }
            }
        } @finally {
            ReleaseMcpStateLock(dir, lockToken);
        }

        if (shouldPollInstead) {
            dispatch_async(dispatch_get_main_queue(), ^{
                [self pollMcpInbox];
            });
        }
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

- (void)deliverMcpCommand:(NSDictionary *)cmd completion:(void (^)(BOOL delivered))completion {
    IMP baseImp = [TEnglishAppDelegate instanceMethodForSelector:@selector(dispatchEventName:payload:toWebView:)];
    IMP curImp = [self methodForSelector:@selector(dispatchEventName:payload:toWebView:)];
    if (curImp != baseImp) {
        [self dispatchEventName:@"tenglish-mcp-command" payload:cmd toWebView:self.webView];
        if (completion) completion(YES);
        return;
    }

    if (!self.webView || ![self.webView respondsToSelector:@selector(evaluateJavaScript:completionHandler:)]) {
        if (completion) completion(NO);
        return;
    }
    NSError *err = nil;
    NSData *jsonData = [NSJSONSerialization dataWithJSONObject:cmd options:0 error:&err];
    if (!jsonData || err) {
        if (completion) completion(NO);
        return;
    }
    NSString *jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
    NSString *script = [NSString stringWithFormat:@"window.dispatchEvent(new CustomEvent('tenglish-mcp-command', { detail: %@ }));", jsonStr];
    [self.webView evaluateJavaScript:script completionHandler:^(id _Nullable result, NSError * _Nullable jsErr) {
        if (completion) completion(jsErr == nil);
    }];
}

- (void)startMcpInboxWatcher {
    [self stopMcpInboxWatcher];
    NSString *inboxDir = [[self mcpDataDirectory] stringByAppendingPathComponent:@"mcp-inbox"];
    NSFileManager *fm = [NSFileManager defaultManager];
    if (![fm fileExistsAtPath:inboxDir]) {
        [fm createDirectoryAtPath:inboxDir withIntermediateDirectories:YES attributes:nil error:nil];
    }
    int fd = open(inboxDir.fileSystemRepresentation, O_EVTONLY);
    if (fd < 0) return;
    dispatch_source_t source = dispatch_source_create(
        DISPATCH_SOURCE_TYPE_VNODE,
        (uintptr_t)fd,
        DISPATCH_VNODE_WRITE | DISPATCH_VNODE_RENAME | DISPATCH_VNODE_EXTEND,
        [self ensureMcpQueue]
    );
    if (!source) {
        close(fd);
        self.inboxWatcherFd = -1;
        return;
    }
    self.inboxWatcherFd = fd;
    __weak TEnglishAppDelegate *weakSelf = self;
    dispatch_source_set_event_handler(source, ^{
        dispatch_async(dispatch_get_main_queue(), ^{
            [weakSelf pollMcpInbox];
        });
    });
    dispatch_source_set_cancel_handler(source, ^{
        close(fd);
    });
    self.inboxWatcher = source;
    dispatch_resume(source);
}

- (void)stopMcpInboxWatcher {
    if (self.inboxWatcher) {
        dispatch_source_cancel(self.inboxWatcher);
        self.inboxWatcher = nil;
        self.inboxWatcherFd = -1;
    }
}

- (void)pollMcpInbox {
    // Wait until WKWebView React shell signals mcpReady so cold-start queued commands are never dropped
    if (self.webView != nil && !self.mcpWebReady) return;
    NSString *dir = [self mcpDataDirectory];
    dispatch_async([self ensureMcpQueue], ^{
        NSFileManager *fm = [NSFileManager defaultManager];
        NSMutableSet<NSString *> *inFlight = [self ensureInFlightInboxFiles];
        NSMutableArray<NSDictionary *> *fileTasks = [NSMutableArray array];

        // 1. Race-free per-command directory queue (mcp-inbox/*.json) with in-flight tracking & post-delivery unlink
        NSString *inboxDir = [dir stringByAppendingPathComponent:@"mcp-inbox"];
        if ([fm fileExistsAtPath:inboxDir]) {
            NSArray<NSString *> *entries = [[fm contentsOfDirectoryAtPath:inboxDir error:nil]
                sortedArrayUsingSelector:@selector(compare:)];
            for (NSString *fname in entries) {
                if (![fname hasSuffix:@".json"] || [fname hasSuffix:@".tmp"]) continue;
                if ([inFlight containsObject:fname]) continue;
                NSString *fullPath = [inboxDir stringByAppendingPathComponent:fname];
                NSData *raw = [NSData dataWithContentsOfFile:fullPath];
                if (!raw || raw.length == 0) {
                    [fm removeItemAtPath:fullPath error:nil];
                    continue;
                }
                NSError *err = nil;
                id parsed = [NSJSONSerialization JSONObjectWithData:raw options:0 error:&err];
                if (err || ![parsed isKindOfClass:[NSDictionary class]]) {
                    [fm removeItemAtPath:fullPath error:nil];
                    continue;
                }
                [inFlight addObject:fname];
                [fileTasks addObject:@{@"fname": fname, @"path": fullPath, @"cmd": (NSDictionary *)parsed}];
            }
        }

        // 2. Legacy array file compatibility (mcp-inbox.json)
        NSMutableArray<NSDictionary *> *legacyCommands = [NSMutableArray array];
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
                                [legacyCommands addObject:(NSDictionary *)item];
                            }
                        }
                    }
                }
            }
        }

        if (fileTasks.count == 0 && legacyCommands.count == 0) return;
        dispatch_async(dispatch_get_main_queue(), ^{
            for (NSDictionary *task in fileTasks) {
                NSString *fname = task[@"fname"];
                NSString *fullPath = task[@"path"];
                NSDictionary *cmd = task[@"cmd"];
                [self deliverMcpCommand:cmd completion:^(BOOL delivered) {
                    dispatch_async([self ensureMcpQueue], ^{
                        if (delivered) {
                            [[NSFileManager defaultManager] removeItemAtPath:fullPath error:nil];
                        }
                        [[self ensureInFlightInboxFiles] removeObject:fname];
                    });
                }];
            }
            for (NSDictionary *cmd in legacyCommands) {
                [self deliverMcpCommand:cmd completion:nil];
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

// Universal native HTTP proxy (eliminates WKWebView CORS / PNA issues, enforces body size caps & cross-origin redirect auth strip)
- (NSMutableURLRequest *)buildNativeRequestFromDict:(NSDictionary *)dict timeoutSec:(NSTimeInterval)timeoutSec {
    NSString *urlString = [dict[@"url"] isKindOfClass:[NSString class]] ? dict[@"url"] : @"";
    NSString *method = [dict[@"method"] isKindOfClass:[NSString class]] ? dict[@"method"] : @"GET";
    NSString *token = [dict[@"token"] isKindOfClass:[NSString class]] ? dict[@"token"] : @"";
    NSString *bodyStr = [dict[@"body"] isKindOfClass:[NSString class]] ? dict[@"body"] : nil;
    NSDictionary *extraHeaders = [dict[@"headers"] isKindOfClass:[NSDictionary class]] ? dict[@"headers"] : nil;

    NSURL *url = [NSURL URLWithString:urlString];
    if (!IsAllowedNativeURL(url)) return nil;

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
    return req;
}

- (void)handleNativeHttpRequest:(NSDictionary *)dict eventName:(NSString *)eventName fromWebView:(WKWebView *)sourceWebView {
    NSString *requestId = [dict[@"requestId"] isKindOfClass:[NSString class]] ? dict[@"requestId"] : @"";
    NSNumber *timeoutMsNum = [dict[@"timeoutMs"] isKindOfClass:[NSNumber class]] ? dict[@"timeoutMs"] : nil;
    NSTimeInterval timeoutSec = timeoutMsNum ? MAX(0.1, MIN(60.0, [timeoutMsNum doubleValue] / 1000.0)) : 25.0;

    NSMutableURLRequest *req = [self buildNativeRequestFromDict:dict timeoutSec:timeoutSec];
    if (!req) {
        [self dispatchEventName:eventName payload:@{
            @"requestId": requestId,
            @"ok": @NO,
            @"status": @0,
            @"error": @"HTTP URL host is not allowed"
        } toWebView:sourceWebView];
        return;
    }

    NSURLSession *session = [NSURLSession sessionWithConfiguration:[NSURLSessionConfiguration ephemeralSessionConfiguration] delegate:self delegateQueue:nil];
    NSURLSessionDataTask *task = [session dataTaskWithRequest:req];
    NSValue *taskKey = [NSValue valueWithPointer:(__bridge const void *)task];
    @synchronized (self) {
        if (!self.httpTaskMeta) self.httpTaskMeta = [NSMutableDictionary dictionary];
        NSMutableDictionary *meta = [@{
            @"task": task,
            @"requestId": requestId,
            @"eventName": eventName,
            @"isStream": @NO,
            @"buffer": [NSMutableData data],
            @"totalBytes": @0,
            @"maxBytes": @(4 * 1024 * 1024)
        } mutableCopy];
        if (sourceWebView) meta[@"sourceWebView"] = sourceWebView;
        self.httpTaskMeta[taskKey] = meta;
    }
    [task resume];
    [session finishTasksAndInvalidate];
}

// Real-Time Streaming AI HTTP Proxy (SSE / NDJSON via NSURLSessionDataDelegate -> tenglish-http-stream)
- (void)handleNativeHttpStreamRequest:(NSDictionary *)dict fromWebView:(WKWebView *)sourceWebView {
    NSString *requestId = [dict[@"requestId"] isKindOfClass:[NSString class]] ? dict[@"requestId"] : @"";
    NSNumber *timeoutMsNum = [dict[@"timeoutMs"] isKindOfClass:[NSNumber class]] ? dict[@"timeoutMs"] : nil;
    NSTimeInterval timeoutSec = timeoutMsNum ? MAX(1.0, MIN(90.0, [timeoutMsNum doubleValue] / 1000.0)) : 45.0;

    NSMutableURLRequest *req = [self buildNativeRequestFromDict:dict timeoutSec:timeoutSec];
    if (!req) {
        [self dispatchEventName:@"tenglish-http-stream" payload:@{
            @"requestId": requestId,
            @"type": @"done",
            @"ok": @NO,
            @"status": @0,
            @"error": @"HTTP URL host is not allowed"
        } toWebView:sourceWebView];
        return;
    }

    NSURLSession *session = [NSURLSession sessionWithConfiguration:[NSURLSessionConfiguration ephemeralSessionConfiguration] delegate:self delegateQueue:nil];
    NSURLSessionDataTask *task = [session dataTaskWithRequest:req];
    NSValue *taskKey = [NSValue valueWithPointer:(__bridge const void *)task];
    @synchronized (self) {
        if (!self.httpTaskMeta) self.httpTaskMeta = [NSMutableDictionary dictionary];
        if (!self.streamTasksById) self.streamTasksById = [NSMutableDictionary dictionary];
        NSMutableDictionary *meta = [@{
            @"task": task,
            @"requestId": requestId,
            @"eventName": @"tenglish-http-stream",
            @"isStream": @YES,
            @"pendingUtf8": [NSMutableData data],
            @"totalBytes": @0,
            @"maxBytes": @(4 * 1024 * 1024)
        } mutableCopy];
        if (sourceWebView) meta[@"sourceWebView"] = sourceWebView;
        self.httpTaskMeta[taskKey] = meta;
        if (requestId.length > 0) {
            self.streamTasksById[requestId] = task;
        }
    }
    [task resume];
    [session finishTasksAndInvalidate];
}

- (void)handleCancelNativeHttpStream:(NSDictionary *)dict {
    NSString *requestId = [dict[@"requestId"] isKindOfClass:[NSString class]] ? dict[@"requestId"] : @"";
    if (!requestId.length) return;
    NSURLSessionDataTask *task = nil;
    @synchronized (self) {
        task = self.streamTasksById[requestId];
        [self.streamTasksById removeObjectForKey:requestId];
    }
    if (task) {
        [task cancel];
    }
}

- (void)appendVieneuStderrChunk:(NSData *)chunk {
    if (!chunk || chunk.length == 0) return;
    NSString *text = [[NSString alloc] initWithData:chunk encoding:NSUTF8StringEncoding];
    if (!text.length) return;
    NSArray<NSString *> *lines = [text componentsSeparatedByCharactersInSet:[NSCharacterSet newlineCharacterSet]];
    @synchronized (self) {
        if (!self.vieneuStderrLines) self.vieneuStderrLines = [NSMutableArray array];
        for (NSString *rawLine in lines) {
            NSString *trimmed = [rawLine stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
            if (!trimmed.length) continue;
            [self.vieneuStderrLines addObject:trimmed];
            while (self.vieneuStderrLines.count > 20) {
                [self.vieneuStderrLines removeObjectAtIndex:0];
            }
        }
    }
}

- (NSArray<NSString *> *)snapshotVieneuStderrLines {
    @synchronized (self) {
        return self.vieneuStderrLines ? [self.vieneuStderrLines copy] : @[];
    }
}

- (NSInteger)probeLocalVieneuPortList:(NSArray<NSNumber *> *)ports {
    for (NSNumber *p in ports) {
        NSInteger portVal = p.integerValue;
        if (IsVerifiedLocalVieneuPort(portVal)) {
            return portVal;
        }
    }
    return 0;
}

- (NSInteger)probeLocalVieneuPorts {
    return [self probeLocalVieneuPortList:@[@8766, @8765, @8000]];
}

// 1-Click Local Direct VieNeu-TTS v3 Turbo Engine Launcher (configurable loopback port, default 8766, 48kHz ONNX int8)
- (void)handleStartLocalVieneu:(NSDictionary *)dict fromWebView:(WKWebView *)sourceWebView {
    NSString *requestId = [dict[@"requestId"] isKindOfClass:[NSString class]] ? dict[@"requestId"] : @"";
    NSInteger port = ValidateLoopbackPort(dict[@"port"], 8766);

    if ((self.localVieneuTask && self.localVieneuTask.isRunning && self.localVieneuPort == port) || LocalVieneuPortInUse(port)) {
        self.localVieneuPort = port;
        [self dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
            @"requestId": requestId,
            @"ok": @YES,
            @"running": @YES,
            @"port": @(port),
            @"message": [NSString stringWithFormat:@"VieNeu Direct Engine đã đang chạy sẵn tại cổng %ld.", (long)port]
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
            @"port": @(port),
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

        @synchronized (self) {
            [self.vieneuStderrLines removeAllObjects];
        }
        NSPipe *errPipe = [NSPipe pipe];
        task.standardError = errPipe;
        __weak TEnglishAppDelegate *weakSelf = self;
        errPipe.fileHandleForReading.readabilityHandler = ^(NSFileHandle *handle) {
            NSData *chunk = [handle availableData];
            if (chunk.length == 0) {
                handle.readabilityHandler = nil;
                return;
            }
            [weakSelf appendVieneuStderrChunk:chunk];
        };

        NSError *launchErr = nil;
        BOOL started = [task launchAndReturnError:&launchErr];
        if (!started || launchErr) {
            errPipe.fileHandleForReading.readabilityHandler = nil;
            [self dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
                @"requestId": requestId,
                @"ok": @NO,
                @"running": @NO,
                @"port": @(port),
                @"message": launchErr ? launchErr.localizedDescription : @"Không thể khởi chạy tiến trình VieNeu."
            } toWebView:sourceWebView];
            return;
        }
        self.localVieneuTask = task;
        self.localVieneuPort = port;
        self.vieneuStderrPipe = errPipe;

        // Brief non-blocking health verification after launch to catch immediate Python/uvicorn crashes
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(250 * NSEC_PER_MSEC)), dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
            TEnglishAppDelegate *strongSelf = weakSelf;
            if (!strongSelf) return;
            BOOL alive = task.isRunning || LocalVieneuPortInUse(port);
            NSArray<NSString *> *stderrTail = [strongSelf snapshotVieneuStderrLines];
            dispatch_async(dispatch_get_main_queue(), ^{
                if (!alive) {
                    NSString *lastErr = stderrTail.lastObject ?: @"Tiến trình VieNeu dừng đột ngột sau khi khởi chạy.";
                    [strongSelf dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
                        @"requestId": requestId,
                        @"ok": @NO,
                        @"running": @NO,
                        @"port": @(port),
                        @"stderrTail": stderrTail,
                        @"message": [NSString stringWithFormat:@"VieNeu thoát sớm (exit %d): %@", task.terminationStatus, lastErr]
                    } toWebView:sourceWebView];
                } else {
                    [strongSelf dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
                        @"requestId": requestId,
                        @"ok": @YES,
                        @"running": @YES,
                        @"port": @(port),
                        @"stderrTail": stderrTail,
                        @"message": [NSString stringWithFormat:@"Đang khởi chạy VieNeu Direct Engine (ONNX 48kHz) tại cổng %ld (~3 giây)...", (long)port]
                    } toWebView:sourceWebView];
                }
            });
        });
    } @catch (NSException *ex) {
        [self dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
            @"requestId": requestId,
            @"ok": @NO,
            @"running": @NO,
            @"port": @(port),
            @"message": ex.reason ?: @"Lỗi ngoại lệ khi khởi chạy VieNeu Direct Engine"
        } toWebView:sourceWebView];
    }
}

- (void)handleCheckLocalVieneuStatus:(NSDictionary *)dict fromWebView:(WKWebView *)sourceWebView {
    NSString *requestId = [dict[@"requestId"] isKindOfClass:[NSString class]] ? dict[@"requestId"] : @"";
    NSInteger port = ValidateLoopbackPort(dict[@"port"], self.localVieneuPort ?: 8766);
    BOOL autoProbe = [dict[@"autoProbe"] boolValue];
    __weak TEnglishAppDelegate *weakSelf = self;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        TEnglishAppDelegate *strongSelf = weakSelf;
        if (!strongSelf) return;
        BOOL running = IsVerifiedLocalVieneuPort(port);
        NSInteger detectedPort = running ? port : (autoProbe ? [strongSelf probeLocalVieneuPorts] : 0);
        NSArray<NSString *> *stderrTail = [strongSelf snapshotVieneuStderrLines];
        dispatch_async(dispatch_get_main_queue(), ^{
            if (detectedPort > 0) {
                strongSelf.detectedVieneuPort = detectedPort;
            } else if (!running && strongSelf.detectedVieneuPort == port) {
                strongSelf.detectedVieneuPort = 0;
                strongSelf.emittedVieneuPort = 0;
            }
            [strongSelf dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
                @"requestId": requestId,
                @"ok": @YES,
                @"running": @(running || detectedPort > 0),
                @"port": @(detectedPort > 0 ? detectedPort : port),
                @"detectedPort": @(detectedPort),
                @"stderrTail": stderrTail,
                @"message": (running || detectedPort > 0)
                    ? [NSString stringWithFormat:@"Cổng VieNeu %ld đang hoạt động.", (long)(detectedPort > 0 ? detectedPort : port)]
                    : [NSString stringWithFormat:@"Cổng VieNeu %ld chưa mở.", (long)port]
            } toWebView:sourceWebView];
        });
    });
}

- (void)handleStopLocalVieneu:(NSDictionary *)dict fromWebView:(WKWebView *)sourceWebView {
    NSString *requestId = [dict[@"requestId"] isKindOfClass:[NSString class]] ? dict[@"requestId"] : @"";
    NSInteger port = ValidateLoopbackPort(dict[@"port"], self.localVieneuPort ?: 8766);
    if (self.vieneuStderrPipe) {
        self.vieneuStderrPipe.fileHandleForReading.readabilityHandler = nil;
        self.vieneuStderrPipe = nil;
    }
    NSTask *taskToStop = self.localVieneuTask;
    self.localVieneuTask = nil;
    if (taskToStop && taskToStop.isRunning) {
        [taskToStop terminate];
    }
    __weak TEnglishAppDelegate *weakSelf = self;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        if (taskToStop && taskToStop.isRunning) {
            NSDate *waitUntil = [NSDate dateWithTimeIntervalSinceNow:0.35];
            while (taskToStop.isRunning && waitUntil.timeIntervalSinceNow > 0) {
                usleep(15000);
            }
        }
        BOOL stillRunning = LocalVieneuPortInUse(port);
        dispatch_async(dispatch_get_main_queue(), ^{
            TEnglishAppDelegate *strongSelf = weakSelf;
            if (!strongSelf) return;
            if (!stillRunning && strongSelf.detectedVieneuPort == port) {
                strongSelf.detectedVieneuPort = 0;
                strongSelf.emittedVieneuPort = 0;
            }
            [strongSelf dispatchEventName:@"tenglish-vieneu-daemon" payload:@{
                @"requestId": requestId,
                @"ok": @YES,
                @"running": @(stillRunning),
                @"port": @(port),
                @"message": stillRunning
                    ? [NSString stringWithFormat:@"Đã dừng tiến trình cục bộ, nhưng cổng %ld vẫn đang được một dịch vụ khác giữ.", (long)port]
                    : [NSString stringWithFormat:@"Đã tắt tiến trình VieNeu Direct Engine cục bộ (cổng %ld).", (long)port]
            } toWebView:sourceWebView];
        });
    });
}

// Native macOS On-Device Speech Recognition (SFSpeechRecognizer + AVAudioEngine RMS/Pause Telemetry)
- (void)teardownNativeSpeechCaptureEmitEnded:(BOOL)emitEnded {
    _speechGen.fetch_add(1, std::memory_order_acq_rel);
    NSString *sessionId = self.activeSpeechSessionId;
    WKWebView *targetView = self.speechSourceWebView ?: self.webView;
    BOOL wasActive = self.speechActive;
    self.speechActive = NO;
    self.speechStopping = NO;
    self.pendingSpeechSessionId = nil;

    if (self.audioEngine) {
        @try {
            if (self.audioEngine.isRunning) {
                [self.audioEngine stop];
            }
            [self.audioEngine.inputNode removeTapOnBus:0];
        } @catch (NSException *ex) {
            (void)ex;
        }
        self.audioEngine = nil;
    }
    if (self.speechRequest) {
        @try {
            [self.speechRequest endAudio];
        } @catch (NSException *ex) {
            (void)ex;
        }
        self.speechRequest = nil;
    }
    if (self.speechTask) {
        @try {
            [self.speechTask cancel];
        } @catch (NSException *ex) {
            (void)ex;
        }
        self.speechTask = nil;
    }
    self.speechRecognizer = nil;
    self.activeSpeechSessionId = nil;
    self.speechSourceWebView = nil;

    NSData *capturedPcm = nil;
    uint32_t capturedSr = self.speechPcmSampleRate;
    id pcmLock = self.speechPcmLock ?: self;
    @synchronized (pcmLock) {
        if (emitEnded && self.speechPcm16Data.length > 3200) {
            capturedPcm = [self.speechPcm16Data copy];
        }
        self.speechPcm16Data = nil;
        self.speechPcmSampleRate = 16000;
    }

    if (emitEnded && wasActive && sessionId.length > 0) {
        int64_t totalBuf = _speechTotalBuffers.load(std::memory_order_relaxed);
        int64_t silentBuf = _speechSilentBuffers.load(std::memory_order_relaxed);
        double pauseRatio = totalBuf > 0 ? (double)silentBuf / (double)totalBuf : 0.0;
        NSMutableDictionary *endPayload = [@{
            @"sessionId": sessionId,
            @"type": @"ended",
            @"pauseRatio": @(pauseRatio)
        } mutableCopy];
        if (capturedPcm.length > 0) {
            NSData *wavData = BuildMonoPcm16WavData(capturedPcm, capturedSr);
            if (wavData.length > 44) {
                endPayload[@"audioBase64"] = [wavData base64EncodedStringWithOptions:0];
            }
        }
        [self dispatchEventName:@"tenglish-native-speech"
                        payload:endPayload
                      toWebView:targetView];
    }
}

- (void)beginNativeSpeechSessionWithId:(NSString *)sessionId locale:(NSString *)localeId fromWebView:(WKWebView *)sourceWebView {
    [self teardownNativeSpeechCaptureEmitEnded:NO];

    NSLocale *locale = [NSLocale localeWithLocaleIdentifier:localeId.length > 0 ? localeId : @"en-US"];
    SFSpeechRecognizer *recognizer = [[SFSpeechRecognizer alloc] initWithLocale:locale];
    if (!recognizer || !recognizer.isAvailable) {
        [self dispatchEventName:@"tenglish-native-speech"
                        payload:@{@"sessionId": sessionId, @"type": @"error", @"error": @"speech_recognizer_unavailable"}
                      toWebView:sourceWebView];
        [self dispatchEventName:@"tenglish-native-speech"
                        payload:@{@"sessionId": sessionId, @"type": @"ended"}
                      toWebView:sourceWebView];
        return;
    }

    SFSpeechAudioBufferRecognitionRequest *request = [[SFSpeechAudioBufferRecognitionRequest alloc] init];
    request.shouldReportPartialResults = YES;
    if (@available(macOS 10.15, *)) {
        if (recognizer.supportsOnDeviceRecognition) {
            request.requiresOnDeviceRecognition = YES;
        }
    }

    AVAudioEngine *engine = [[AVAudioEngine alloc] init];
    AVAudioInputNode *inputNode = engine.inputNode;
    AVAudioFormat *format = [inputNode outputFormatForBus:0];
    if (!format || format.sampleRate <= 0 || format.channelCount == 0) {
        [self dispatchEventName:@"tenglish-native-speech"
                        payload:@{@"sessionId": sessionId, @"type": @"error", @"error": @"audio_input_unavailable"}
                      toWebView:sourceWebView];
        [self dispatchEventName:@"tenglish-native-speech"
                        payload:@{@"sessionId": sessionId, @"type": @"ended"}
                      toWebView:sourceWebView];
        return;
    }

    self.speechRecognizer = recognizer;
    self.audioEngine = engine;
    self.speechRequest = request;
    self.speechSourceWebView = sourceWebView;
    self.activeSpeechSessionId = sessionId;
    self.pendingSpeechSessionId = sessionId;
    self.speechActive = YES;
    self.speechStopping = NO;
    double rawSampleRate = format.sampleRate;
    int downsampleStep = (int)MAX(1.0, round(rawSampleRate / 16000.0));
    uint32_t outSampleRate = (uint32_t)MAX(8000.0, round(rawSampleRate / (double)downsampleStep));
    id pcmLock = self.speechPcmLock ?: self;
    @synchronized (pcmLock) {
        self.speechPcm16Data = [NSMutableData dataWithCapacity:65536];
        self.speechPcmSampleRate = outSampleRate;
    }
    _speechTotalBuffers.store(0, std::memory_order_relaxed);
    _speechSilentBuffers.store(0, std::memory_order_relaxed);
    _lastRmsEmitTime.store(0.0, std::memory_order_relaxed);
    uint64_t activeGen = _speechGen.fetch_add(1, std::memory_order_acq_rel) + 1;

    __weak TEnglishAppDelegate *weakSelf = self;
    NSString *capturedSessionId = [sessionId copy];
    @try {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        [inputNode installTapOnBus:0 bufferSize:1024 format:format block:^(AVAudioPCMBuffer * _Nonnull buffer, AVAudioTime * _Nonnull when) {
#pragma clang diagnostic pop
            (void)when;
            TEnglishAppDelegate *strongSelf = weakSelf;
            if (!strongSelf || strongSelf->_speechGen.load(std::memory_order_acquire) != activeGen) return;
            [request appendAudioPCMBuffer:buffer];

            float rms = 0.0f;
            double pitchHz = 0.0;
            if (buffer.floatChannelData && buffer.frameLength > 0) {
                float *samples = buffer.floatChannelData[0];
                double sumSq = 0.0;
                for (AVAudioFrameCount i = 0; i < buffer.frameLength; i++) {
                    double s = samples[i];
                    sumSq += s * s;
                }
                rms = (float)sqrt(sumSq / (double)buffer.frameLength);
                if (rms >= 0.015f) {
                    pitchHz = EstimateNativePitchHz(samples, buffer.frameLength, rawSampleRate);
                }

                // Append downsampled mono PCM16 (capped at ~3MB ≈ 95s at 16kHz) for zero-dual-mic A/B playback
                @synchronized (strongSelf.speechPcmLock ?: strongSelf) {
                    if (strongSelf.speechPcm16Data && strongSelf.speechPcm16Data.length < 3 * 1024 * 1024) {
                        AVAudioFrameCount outSamples = (buffer.frameLength + (AVAudioFrameCount)downsampleStep - 1) / (AVAudioFrameCount)downsampleStep;
                        int16_t stackBuf[1024];
                        AVAudioFrameCount countToWrite = MIN(outSamples, (AVAudioFrameCount)1024);
                        AVAudioFrameCount written = 0;
                        for (AVAudioFrameCount idx = 0; idx < buffer.frameLength && written < countToWrite; idx += (AVAudioFrameCount)downsampleStep) {
                            float clamped = MAX(-1.0f, MIN(1.0f, samples[idx]));
                            stackBuf[written++] = (int16_t)(clamped * 32767.0f);
                        }
                        if (written > 0) {
                            [strongSelf.speechPcm16Data appendBytes:stackBuf length:written * sizeof(int16_t)];
                        }
                    }
                }
            }
            int64_t totalBuf = strongSelf->_speechTotalBuffers.fetch_add(1, std::memory_order_relaxed) + 1;
            int64_t silentBuf = rms < 0.015f
                ? (strongSelf->_speechSilentBuffers.fetch_add(1, std::memory_order_relaxed) + 1)
                : strongSelf->_speechSilentBuffers.load(std::memory_order_relaxed);
            NSTimeInterval now = CFAbsoluteTimeGetCurrent();
            double prevEmit = strongSelf->_lastRmsEmitTime.load(std::memory_order_relaxed);
            if (now - prevEmit >= 0.1 && strongSelf->_lastRmsEmitTime.compare_exchange_weak(prevEmit, now, std::memory_order_relaxed)) {
                double pauseRatio = totalBuf > 0 ? (double)silentBuf / (double)totalBuf : 0.0;
                double level = MIN(1.0, (double)rms * 6.0);
                double emittedPitch = pitchHz;
                dispatch_async(dispatch_get_main_queue(), ^{
                    TEnglishAppDelegate *mainSelf = weakSelf;
                    if (!mainSelf || mainSelf->_speechGen.load(std::memory_order_acquire) != activeGen) return;
                    NSMutableDictionary *rmsPayload = [@{
                        @"sessionId": capturedSessionId,
                        @"type": @"rms",
                        @"rmsLevel": @(level),
                        @"pauseRatio": @(pauseRatio)
                    } mutableCopy];
                    if (emittedPitch > 0.0) {
                        rmsPayload[@"pitchHz"] = @(emittedPitch);
                    }
                    [mainSelf dispatchEventName:@"tenglish-native-speech"
                                        payload:rmsPayload
                                      toWebView:sourceWebView];
                });
            }
        }];
    } @catch (NSException *ex) {
        [self teardownNativeSpeechCaptureEmitEnded:NO];
        [self dispatchEventName:@"tenglish-native-speech"
                        payload:@{@"sessionId": sessionId, @"type": @"error", @"error": ex.reason ?: @"audio_tap_install_failed"}
                      toWebView:sourceWebView];
        [self dispatchEventName:@"tenglish-native-speech"
                        payload:@{@"sessionId": sessionId, @"type": @"ended"}
                      toWebView:sourceWebView];
        return;
    }

    NSError *startErr = nil;
    [engine prepare];
    if (![engine startAndReturnError:&startErr] || startErr) {
        [self teardownNativeSpeechCaptureEmitEnded:NO];
        [self dispatchEventName:@"tenglish-native-speech"
                        payload:@{@"sessionId": sessionId, @"type": @"error", @"error": startErr.localizedDescription ?: @"audio_engine_start_failed"}
                      toWebView:sourceWebView];
        [self dispatchEventName:@"tenglish-native-speech"
                        payload:@{@"sessionId": sessionId, @"type": @"ended"}
                      toWebView:sourceWebView];
        return;
    }

    self.speechTask = [recognizer recognitionTaskWithRequest:request resultHandler:^(SFSpeechRecognitionResult * _Nullable result, NSError * _Nullable error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            TEnglishAppDelegate *strongSelf = weakSelf;
            if (!strongSelf || strongSelf->_speechGen.load(std::memory_order_acquire) != activeGen || !strongSelf.speechActive) return;
            int64_t totalBuf = strongSelf->_speechTotalBuffers.load(std::memory_order_relaxed);
            int64_t silentBuf = strongSelf->_speechSilentBuffers.load(std::memory_order_relaxed);
            double pauseRatio = totalBuf > 0 ? (double)silentBuf / (double)totalBuf : 0.0;
            if (result) {
                NSString *txt = result.bestTranscription.formattedString ?: @"";
                [strongSelf dispatchEventName:@"tenglish-native-speech"
                                      payload:@{
                                          @"sessionId": capturedSessionId,
                                          @"type": result.isFinal ? @"final" : @"interim",
                                          @"text": txt,
                                          @"pauseRatio": @(pauseRatio)
                                      }
                                    toWebView:sourceWebView];
                if (result.isFinal) {
                    [strongSelf teardownNativeSpeechCaptureEmitEnded:YES];
                }
            } else if (error) {
                // During graceful stop flush, SFSpeechRecognizer commonly fires benign "No speech detected"/canceled errors
                if (!strongSelf.speechStopping) {
                    [strongSelf dispatchEventName:@"tenglish-native-speech"
                                          payload:@{
                                              @"sessionId": capturedSessionId,
                                              @"type": @"error",
                                              @"error": error.localizedDescription ?: @"speech_recognition_error"
                                          }
                                        toWebView:sourceWebView];
                }
                [strongSelf teardownNativeSpeechCaptureEmitEnded:YES];
            }
        });
    }];
}

- (void)handleStartNativeSpeechCapture:(NSDictionary *)dict fromWebView:(WKWebView *)sourceWebView {
    NSString *sessionId = [dict[@"sessionId"] isKindOfClass:[NSString class]] ? dict[@"sessionId"] : [[NSUUID UUID] UUIDString];
    NSString *localeId = [dict[@"locale"] isKindOfClass:[NSString class]] ? dict[@"locale"] : @"en-US";
    [self teardownNativeSpeechCaptureEmitEnded:NO];
    self.pendingSpeechSessionId = sessionId;
    __weak TEnglishAppDelegate *weakSelf = self;
    [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
        if (status != SFSpeechRecognizerAuthorizationStatusAuthorized) {
            dispatch_async(dispatch_get_main_queue(), ^{
                TEnglishAppDelegate *strongSelf = weakSelf;
                if (!strongSelf || ![strongSelf.pendingSpeechSessionId isEqualToString:sessionId]) return;
                strongSelf.pendingSpeechSessionId = nil;
                [strongSelf dispatchEventName:@"tenglish-native-speech"
                                      payload:@{@"sessionId": sessionId, @"type": @"error", @"error": @"speech_permission_denied"}
                                    toWebView:sourceWebView];
                [strongSelf dispatchEventName:@"tenglish-native-speech"
                                      payload:@{@"sessionId": sessionId, @"type": @"ended"}
                                    toWebView:sourceWebView];
            });
            return;
        }
        [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
            dispatch_async(dispatch_get_main_queue(), ^{
                TEnglishAppDelegate *strongSelf = weakSelf;
                if (!strongSelf || ![strongSelf.pendingSpeechSessionId isEqualToString:sessionId]) return;
                if (!granted) {
                    strongSelf.pendingSpeechSessionId = nil;
                    [strongSelf dispatchEventName:@"tenglish-native-speech"
                                          payload:@{@"sessionId": sessionId, @"type": @"error", @"error": @"microphone_permission_denied"}
                                        toWebView:sourceWebView];
                    [strongSelf dispatchEventName:@"tenglish-native-speech"
                                          payload:@{@"sessionId": sessionId, @"type": @"ended"}
                                        toWebView:sourceWebView];
                    return;
                }
                [strongSelf beginNativeSpeechSessionWithId:sessionId locale:localeId fromWebView:sourceWebView];
            });
        }];
    }];
}

- (void)handleStopNativeSpeechCapture:(NSDictionary *)dict {
    NSString *sessionId = [dict[@"sessionId"] isKindOfClass:[NSString class]] ? dict[@"sessionId"] : nil;
    if (sessionId.length > 0) {
        if (self.activeSpeechSessionId.length > 0 && ![sessionId isEqualToString:self.activeSpeechSessionId]) {
            return;
        }
        if (self.activeSpeechSessionId.length == 0 && self.pendingSpeechSessionId.length > 0 &&
            ![sessionId isEqualToString:self.pendingSpeechSessionId]) {
            return;
        }
        if (self.pendingSpeechSessionId.length > 0 && [sessionId isEqualToString:self.pendingSpeechSessionId]) {
            self.pendingSpeechSessionId = nil;
        }
    } else {
        self.pendingSpeechSessionId = nil;
    }

    if (self.speechActive && self.speechTask) {
        if (self.speechStopping) return;
        self.speechStopping = YES;
        // Flush final recognition words cleanly before tearing down the task (350ms grace timeout)
        if (self.audioEngine) {
            @try {
                if (self.audioEngine.isRunning) [self.audioEngine stop];
                [self.audioEngine.inputNode removeTapOnBus:0];
            } @catch (NSException *ex) {
                (void)ex;
            }
            self.audioEngine = nil;
        }
        if (self.speechRequest) {
            @try {
                [self.speechRequest endAudio];
            } @catch (NSException *ex) {
                (void)ex;
            }
            self.speechRequest = nil;
        }
        @try {
            [self.speechTask finish];
        } @catch (NSException *ex) {
            (void)ex;
        }
        uint64_t flushGen = _speechGen.load(std::memory_order_acquire);
        __weak TEnglishAppDelegate *weakSelf = self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(350 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
            TEnglishAppDelegate *strongSelf = weakSelf;
            if (!strongSelf || strongSelf->_speechGen.load(std::memory_order_acquire) != flushGen || !strongSelf.speechActive) return;
            [strongSelf teardownNativeSpeechCaptureEmitEnded:YES];
        });
        return;
    }

    [self teardownNativeSpeechCaptureEmitEnded:YES];
}

- (void)handleReadClipboard:(NSDictionary *)dict fromWebView:(WKWebView *)sourceWebView {
    NSString *requestId = [dict[@"requestId"] isKindOfClass:[NSString class]] ? dict[@"requestId"] : @"";
    NSString *raw = [[NSPasteboard generalPasteboard] stringForType:NSPasteboardTypeString] ?: @"";
    NSString *trimmed = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (trimmed.length > 2000) {
        trimmed = [trimmed substringToIndex:2000];
    }
    [self dispatchEventName:@"tenglish-clipboard-response"
                    payload:@{@"requestId": requestId, @"text": trimmed ?: @""}
                  toWebView:sourceWebView];
}

- (void)handleOpenExternalUrl:(NSDictionary *)dict fromWebView:(WKWebView *)sourceWebView {
    NSString *requestId = [dict[@"requestId"] isKindOfClass:[NSString class]] ? dict[@"requestId"] : @"";
    NSString *urlString = [dict[@"url"] isKindOfClass:[NSString class]] ? dict[@"url"] : @"";
    NSURL *url = [NSURL URLWithString:urlString];
    if (!IsAllowedExternalUrl(url)) {
        [self dispatchEventName:@"tenglish-external-url-response"
                        payload:@{@"requestId": requestId, @"ok": @NO, @"error": @"External URL is not allowlisted"}
                      toWebView:sourceWebView];
        return;
    }
    BOOL opened = [[NSWorkspace sharedWorkspace] openURL:url];
    [self dispatchEventName:@"tenglish-external-url-response"
                    payload:@{@"requestId": requestId, @"ok": @(opened)}
                  toWebView:sourceWebView];
}

// Native macOS Floating Liquid Glass Vocabulary Notification HUD
- (void)dismissVocabHud {
    [self.vocabHudTimer invalidate];
    self.vocabHudTimer = nil;
    if (self.vocabHudPanel) {
        [self.vocabHudPanel orderOut:nil];
    }
}

- (void)hudAutoExpireTimerFired:(NSTimer *)timer {
    (void)timer;
    NSString *cid = self.activeHudCardId;
    BOOL shouldEmitDismiss = !self.hudActed && cid.length > 0;
    self.hudActed = YES;
    [self dismissVocabHud];
    if (shouldEmitDismiss) {
        [self dispatchEventName:@"tenglish-vocab-hud-action"
                        payload:@{@"type": @"dismiss", @"cardId": cid}
                      toWebView:self.webView];
    }
}

- (void)hudHoverChanged:(BOOL)hovering {
    if (hovering) {
        if (self.vocabHudTimer) self.vocabHudRemaining = MAX(0.1, self.vocabHudTimer.fireDate.timeIntervalSinceNow);
        [self.vocabHudTimer invalidate];
        self.vocabHudTimer = nil;
    } else if (self.vocabHudPanel.isVisible && !self.vocabHudTimer) {
        SEL sel = self.hudActed ? @selector(dismissVocabHud) : @selector(hudAutoExpireTimerFired:);
        self.vocabHudTimer = [NSTimer scheduledTimerWithTimeInterval:MAX(0.1, self.vocabHudRemaining)
            target:self selector:sel userInfo:nil repeats:NO];
    }
}

- (void)hudRevealClicked:(NSButton *)sender {
    self.hudMeaningField.hidden = NO;
    self.hudExampleField.hidden = NO;
    sender.hidden = YES;
}

- (void)hudSnoozeClicked:(id)sender {
    if (self.hudActed) return;
    NSString *cid = self.activeHudCardId;
    self.hudActed = YES;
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

- (void)hudRateWithRating:(NSInteger)rating outcome:(NSString *)outcome {
    if (self.hudActed) return;
    NSString *cid = self.activeHudCardId;
    self.hudActed = YES;
    [self dismissVocabHud];
    if (!cid) return;
    NSMutableDictionary *payload = [@{@"type": @"rate", @"cardId": cid, @"rating": @(rating)} mutableCopy];
    if (outcome.length > 0) payload[@"outcome"] = outcome;
    [self dispatchEventName:@"tenglish-vocab-hud-action" payload:payload toWebView:self.webView];
}

- (void)hudRateButtonClicked:(NSButton *)sender {
    NSInteger rating = MAX(1, MIN(4, sender.tag));
    [self hudRateWithRating:rating outcome:(rating == 1 ? @"again" : @"remembered")];
}

- (void)hudQuizChoiceClicked:(NSButton *)sender {
    if (self.hudActed) return;
    NSInteger idx = sender.tag;
    if (idx < 0 || idx >= (NSInteger)self.activeHudQuizChoices.count) return;
    NSDictionary *choice = self.activeHudQuizChoices[(NSUInteger)idx];
    BOOL isCorrect = [choice[@"isCorrect"] boolValue];
    NSString *cid = self.activeHudCardId;
    self.hudActed = YES;

    // Hide all 4 quiz choice buttons immediately so revealed meaning/example and banner have zero overlap
    for (NSButton *btn in self.hudQuizButtons) {
        btn.hidden = YES;
    }
    self.hudMeaningField.hidden = NO;
    self.hudExampleField.hidden = NO;
    if (self.hudFeedbackBanner) {
        self.hudFeedbackBanner.stringValue = isCorrect
            ? @"✓ Chính xác! +15 XP (Good)"
            : @"✕ Chưa đúng — Đã xếp ôn lại sớm (Again)";
        self.hudFeedbackBanner.textColor = isCorrect
            ? (self.lightMode
                ? [NSColor colorWithSRGBRed:0.086 green:0.639 blue:0.290 alpha:1.0]
                : [NSColor colorWithSRGBRed:0.204 green:0.827 blue:0.600 alpha:1.0])
            : (self.lightMode
                ? [NSColor colorWithSRGBRed:0.882 green:0.114 blue:0.282 alpha:1.0]
                : [NSColor colorWithSRGBRed:0.984 green:0.443 blue:0.522 alpha:1.0]);
        self.hudFeedbackBanner.hidden = NO;
    }

    // Dispatch synchronous rate event (preserves v5 HUD contract), then auto-dismiss cleanly after ~1.6s
    if (cid.length > 0) {
        [self dispatchEventName:@"tenglish-vocab-hud-action"
                        payload:@{
                            @"type": @"rate",
                            @"cardId": cid,
                            @"rating": @(isCorrect ? 3 : 1),
                            @"outcome": (isCorrect ? @"quiz-correct" : @"quiz-wrong")
                        }
                      toWebView:self.webView];
    }

    [self.vocabHudTimer invalidate];
    self.vocabHudRemaining = 1.6;
    self.vocabHudTimer = [NSTimer scheduledTimerWithTimeInterval:1.6
                                                          target:self
                                                        selector:@selector(dismissVocabHud)
                                                        userInfo:nil
                                                         repeats:NO];
}

- (void)hudNextClicked:(id)sender {
    NSString *cid = self.activeHudCardId ?: @"";
    self.hudActed = YES;
    [self dismissVocabHud];
    [self dispatchEventName:@"tenglish-vocab-hud-action"
                    payload:@{@"type": @"next", @"cardId": cid}
                  toWebView:self.webView];
}

- (void)hudRememberedClicked:(id)sender {
    [self hudRateWithRating:3 outcome:@"remembered"];
}

- (void)hudAgainClicked:(id)sender {
    [self hudRateWithRating:1 outcome:@"again"];
}

- (void)hudOpenAppClicked:(id)sender {
    self.hudActed = YES;
    [self dismissVocabHud];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
    [self dispatchEventName:@"tenglish-vocab-hud-action"
                    payload:@{@"type": @"open", @"cardId": self.activeHudCardId ?: @""}
                  toWebView:self.webView];
}

- (void)hudCloseClicked:(id)sender {
    if (self.hudActed) {
        [self dismissVocabHud];
        return;
    }
    NSString *cid = self.activeHudCardId;
    self.hudActed = YES;
    [self dismissVocabHud];
    if (!cid) return;
    [self dispatchEventName:@"tenglish-vocab-hud-action"
                    payload:@{@"type": @"dismiss", @"cardId": cid}
                  toWebView:self.webView];
}

- (NSScreen *)cursorActiveScreen {
    NSPoint mouseLoc = [NSEvent mouseLocation];
    for (NSScreen *scr in [NSScreen screens]) {
        if (NSPointInRect(mouseLoc, scr.frame)) {
            return scr;
        }
    }
    return [NSScreen mainScreen];
}

- (void)showNativeVocabHud:(NSDictionary *)dict {
    NSString *cardId = [dict[@"cardId"] isKindOfClass:[NSString class]] ? dict[@"cardId"] : @"";
    NSString *word = [dict[@"word"] isKindOfClass:[NSString class]] ? dict[@"word"] : @"Vocabulary";
    NSString *ipa = [dict[@"ipa"] isKindOfClass:[NSString class]] ? dict[@"ipa"] : @"";
    NSString *meaningVi = [dict[@"meaningVi"] isKindOfClass:[NSString class]] ? dict[@"meaningVi"] : @"";
    NSString *example = [dict[@"example"] isKindOfClass:[NSString class]] ? dict[@"example"] : @"";
    NSString *cefr = [dict[@"cefr"] isKindOfClass:[NSString class]] ? dict[@"cefr"] : @"B2";
    BOOL hideMeaning = [dict[@"hideMeaning"] boolValue];
    NSArray *rawChoices = [dict[@"quizChoices"] isKindOfClass:[NSArray class]] ? (NSArray *)dict[@"quizChoices"] : nil;
    NSMutableArray<NSDictionary *> *quizChoices = [NSMutableArray array];
    for (id item in rawChoices) {
        if ([item isKindOfClass:[NSDictionary class]] && [item[@"meaningVi"] isKindOfClass:[NSString class]]) {
            [quizChoices addObject:(NSDictionary *)item];
            if (quizChoices.count == 4) break;
        }
    }
    BOOL hasQuiz = hideMeaning && quizChoices.count >= 2;
    self.activeHudQuizChoices = quizChoices;
    self.hudQuizButtons = [NSMutableArray array];
    self.hudActed = NO;

    self.activeHudCardId = cardId;
    [self dismissVocabHud];

    BOOL sysReduce = [NSWorkspace sharedWorkspace].accessibilityDisplayShouldReduceTransparency;
    BOOL effectiveReduce = sysReduce || self.userReduceTransparency;
    NSColor *accentColor = self.lightMode
        ? [NSColor colorWithSRGBRed:0.008 green:0.518 blue:0.780 alpha:1.0] // #0284C7 accessible contrast in Light Mode
        : [NSColor colorWithSRGBRed:0.220 green:0.741 blue:0.973 alpha:1.0]; // #38BDF8 in Dark Mode

    NSScreen *screen = [self cursorActiveScreen];
    NSRect visible = screen ? screen.visibleFrame : NSMakeRect(0, 0, 1440, 900);
    CGFloat w = 384.0;
    CGFloat h = hasQuiz ? 268.0 : 218.0;
    NSRect frame = NSMakeRect(NSMaxX(visible) - w - 18.0, NSMaxY(visible) - h - 18.0, w, h);

    VocabHudPanel *panel = [[VocabHudPanel alloc] initWithContentRect:frame
                                                            styleMask:(NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel)
                                                              backing:NSBackingStoreBuffered
                                                                defer:NO];
    panel.level = NSFloatingWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    // Keep borderless rounded panel non-opaque so rounded 18px corners never draw black artifacts; solid bg layer provides full opacity when Reduce Transparency is on
    panel.opaque = NO;
    panel.backgroundColor = [NSColor clearColor];
    panel.hasShadow = YES;
    panel.appearance = [NSAppearance appearanceNamed:(self.lightMode ? NSAppearanceNameAqua : NSAppearanceNameDarkAqua)];

    VocabHudContentView *bg = [[VocabHudContentView alloc] initWithFrame:NSMakeRect(0, 0, w, h)];
    __weak TEnglishAppDelegate *weakSelf = self;
    bg.hoverChanged = ^(BOOL hovering) { [weakSelf hudHoverChanged:hovering]; };
    bg.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    bg.wantsLayer = YES;
    bg.layer.cornerRadius = 18.0;
    bg.layer.masksToBounds = YES;
    bg.layer.borderWidth = 1.0;
    bg.layer.borderColor = self.lightMode
        ? [NSColor colorWithWhite:0.0 alpha:0.12].CGColor
        : [NSColor colorWithWhite:1.0 alpha:0.18].CGColor;

    if (effectiveReduce) {
        bg.state = NSVisualEffectStateInactive;
        bg.material = NSVisualEffectMaterialWindowBackground;
        bg.layer.backgroundColor = self.lightMode
            ? [NSColor colorWithSRGBRed:0.957 green:0.961 blue:0.973 alpha:1.0].CGColor
            : [NSColor colorWithSRGBRed:0.047 green:0.055 blue:0.078 alpha:1.0].CGColor;
    } else {
        bg.material = self.lightMode ? NSVisualEffectMaterialPopover : NSVisualEffectMaterialHUDWindow;
        bg.state = NSVisualEffectStateActive;
    }

    // Header badge
    NSTextField *badge = [NSTextField labelWithString:[NSString stringWithFormat:@"T-English · Học Từ Vựng · %@", cefr]];
    badge.frame = NSMakeRect(16, h - 28, w - 54, 16);
    badge.font = [NSFont systemFontOfSize:11 weight:NSFontWeightSemibold];
    badge.textColor = accentColor;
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
    ipaField.textColor = accentColor;
    [bg addSubview:ipaField];

    // Meaning VI + Example
    NSTextField *meaningField = [NSTextField labelWithString:meaningVi];
    meaningField.frame = NSMakeRect(16, h - 102, w - 32, 22);
    meaningField.font = [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold];
    meaningField.lineBreakMode = NSLineBreakByTruncatingTail;
    [bg addSubview:meaningField];

    NSTextField *exField = [NSTextField wrappingLabelWithString:example];
    exField.frame = NSMakeRect(16, h - 134, w - 32, 28);
    exField.font = [NSFont systemFontOfSize:11.5 weight:NSFontWeightRegular];
    exField.textColor = [NSColor secondaryLabelColor];
    exField.maximumNumberOfLines = 2;
    exField.lineBreakMode = NSLineBreakByTruncatingTail;
    [bg addSubview:exField];
    self.hudMeaningField = meaningField;
    self.hudExampleField = exField;
    meaningField.hidden = hideMeaning;
    exField.hidden = hideMeaning;

    // Quiz Feedback Banner (occupies y=84..108 only after quiz choice buttons hide — zero overlap)
    NSTextField *feedbackBanner = [NSTextField labelWithString:@""];
    feedbackBanner.frame = NSMakeRect(16, 84, w - 32, 22);
    feedbackBanner.font = [NSFont systemFontOfSize:12 weight:NSFontWeightSemibold];
    feedbackBanner.lineBreakMode = NSLineBreakByTruncatingTail;
    feedbackBanner.hidden = YES;
    [bg addSubview:feedbackBanner];
    self.hudFeedbackBanner = feedbackBanner;

    NSButton *revealBtn = [NSButton buttonWithTitle:@"Xem nghĩa" target:self action:@selector(hudRevealClicked:)];
    revealBtn.frame = NSMakeRect(16, h - 110, 108, 26);
    revealBtn.bezelStyle = NSBezelStyleRounded;
    revealBtn.hidden = !hideMeaning || hasQuiz;
    [bg addSubview:revealBtn];

    if (hasQuiz) {
        CGFloat colW = (w - 40.0) / 2.0;
        for (NSUInteger i = 0; i < quizChoices.count; i++) {
            NSString *choiceTitle = quizChoices[i][@"meaningVi"] ?: @"";
            if (choiceTitle.length > 26) {
                choiceTitle = [[choiceTitle substringToIndex:25] stringByAppendingString:@"…"];
            }
            NSUInteger row = i / 2;
            NSUInteger col = i % 2;
            CGFloat cx = 16.0 + col * (colW + 8.0);
            CGFloat cy = (h - 118.0) - (row * 34.0);
            NSButton *choiceBtn = [NSButton buttonWithTitle:choiceTitle target:self action:@selector(hudQuizChoiceClicked:)];
            choiceBtn.tag = (NSInteger)i;
            choiceBtn.frame = NSMakeRect(cx, cy, colW, 28);
            choiceBtn.bezelStyle = NSBezelStyleRounded;
            [bg addSubview:choiceBtn];
            [self.hudQuizButtons addObject:choiceBtn];
        }
    }

    // Utility Row (Nghe / Hoãn 10p / Từ tiếp / Mở App)
    NSButton *speakBtn = [NSButton buttonWithTitle:@"Nghe" target:self action:@selector(hudSpeakClicked:)];
    speakBtn.frame = NSMakeRect(16, 44, 72, 26);
    speakBtn.bezelStyle = NSBezelStyleRounded;
    [bg addSubview:speakBtn];

    NSButton *snoozeBtn = [NSButton buttonWithTitle:@"Hoãn 10p" target:self action:@selector(hudSnoozeClicked:)];
    snoozeBtn.frame = NSMakeRect(94, 44, 92, 26);
    snoozeBtn.bezelStyle = NSBezelStyleRounded;
    [bg addSubview:snoozeBtn];

    NSButton *nextBtn = [NSButton buttonWithTitle:@"Từ tiếp" target:self action:@selector(hudNextClicked:)];
    nextBtn.frame = NSMakeRect(192, 44, 84, 26);
    nextBtn.bezelStyle = NSBezelStyleRounded;
    [bg addSubview:nextBtn];

    NSButton *openBtn = [NSButton buttonWithTitle:@"Mở App" target:self action:@selector(hudOpenAppClicked:)];
    openBtn.frame = NSMakeRect(282, 44, 86, 26);
    openBtn.bezelStyle = NSBezelStyleRounded;
    [bg addSubview:openBtn];

    // 4-Button FSRS Rating Row (Quên=1 / Khó=2 / Tốt=3 / Dễ=4)
    NSArray<NSString *> *rateTitles = @[@"Quên", @"Khó", @"Tốt", @"Dễ"];
    CGFloat btnW = (w - 32.0 - 18.0) / 4.0;
    for (NSInteger r = 1; r <= 4; r++) {
        NSButton *rateBtn = [NSButton buttonWithTitle:rateTitles[(NSUInteger)(r - 1)] target:self action:@selector(hudRateButtonClicked:)];
        rateBtn.tag = r;
        rateBtn.frame = NSMakeRect(16.0 + (r - 1) * (btnW + 6.0), 10, btnW, 28);
        rateBtn.bezelStyle = NSBezelStyleRounded;
        if (r == 3) rateBtn.keyEquivalent = @"\r";
        [bg addSubview:rateBtn];
    }

    panel.contentView = bg;
    self.vocabHudPanel = panel;
    [panel orderFrontRegardless];

    self.vocabHudRemaining = 18.0;
    self.vocabHudTimer = [NSTimer scheduledTimerWithTimeInterval:18.0
                                                          target:self
                                                        selector:@selector(hudAutoExpireTimerFired:)
                                                        userInfo:nil
                                                         repeats:NO];
}

// Custom URL Scheme routing: tenglish://lookup?word=..., tenglish://review, tenglish://add?word=...&meaning=...
- (NSDictionary *)parseDeepLinkURL:(NSURL *)url {
    if (!url || ![url.scheme.lowercaseString isEqualToString:@"tenglish"]) return nil;
    NSString *route = url.host.lowercaseString ?: @"";
    if (![route isEqualToString:@"lookup"] && ![route isEqualToString:@"review"] && ![route isEqualToString:@"add"]) {
        return nil;
    }
    NSURLComponents *comps = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
    NSString *word = @"";
    NSString *meaning = @"";
    NSString *deck = @"";
    NSString *sentence = @"";
    for (NSURLQueryItem *qi in comps.queryItems) {
        NSString *val = [qi.value stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";
        if (val.length > 220) val = [val substringToIndex:220];
        NSString *key = qi.name.lowercaseString;
        if ([key isEqualToString:@"word"]) word = val;
        else if ([key isEqualToString:@"meaning"]) meaning = val;
        else if ([key isEqualToString:@"deck"]) deck = val;
        else if ([key isEqualToString:@"sentence"]) sentence = val;
    }
    return @{@"action": route, @"route": route, @"word": word, @"meaning": meaning, @"deck": deck, @"sentence": sentence};
}

- (void)dispatchDeepLinkPayload:(NSDictionary *)payload {
    if (!payload) return;
    if (self.window) {
        [self.window makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
    }
    if (!self.mcpWebReady && self.webView != nil) {
        self.pendingDeepLink = payload;
        return;
    }
    self.pendingDeepLink = nil;
    [self dispatchEventName:@"tenglish-deep-link" payload:payload toWebView:self.webView];
}

- (void)application:(NSApplication *)application openURLs:(NSArray<NSURL *> *)urls {
    (void)application;
    for (NSURL *url in urls) {
        NSDictionary *payload = [self parseDeepLinkURL:url];
        if (payload) {
            [self dispatchDeepLinkPayload:payload];
        }
    }
}

- (void)userContentController:(WKUserContentController *)userContentController
      didReceiveScriptMessage:(WKScriptMessage *)message {
    WKFrameInfo *frame = message.frameInfo;
    NSURL *page = frame.request.URL;
    if (!frame.isMainFrame || ![page.scheme isEqualToString:@"tenglish"] ||
        ![page.host isEqualToString:@"app"] || ![page.path isEqualToString:@"/index.html"]) return;
    if (![message.body isKindOfClass:[NSDictionary class]]) return;
    NSDictionary *dict = (NSDictionary *)message.body;
    NSString *action = dict[@"action"];
    if (action && ![action isKindOfClass:[NSString class]]) return;

    if ([action isEqualToString:@"vieneuRequest"]) {
        [self handleNativeHttpRequest:dict eventName:@"tenglish-vieneu-response" fromWebView:message.webView];
        return;
    }

    if ([action isEqualToString:@"nativeHttpRequest"]) {
        [self handleNativeHttpRequest:dict eventName:@"tenglish-http-response" fromWebView:message.webView];
        return;
    }

    if ([action isEqualToString:@"nativeHttpStreamRequest"]) {
        [self handleNativeHttpStreamRequest:dict fromWebView:message.webView];
        return;
    }

    if ([action isEqualToString:@"cancelNativeHttpStream"]) {
        [self handleCancelNativeHttpStream:dict];
        return;
    }

    if ([action isEqualToString:@"setGlobalHotkey"]) {
        BOOL enable = [dict[@"enabled"] boolValue];
        self.globalHotkeyEnabled = enable;
        if (enable) [self registerGlobalHotkey];
        else [self unregisterGlobalHotkey];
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
        if (self.pendingDeepLink) {
            NSDictionary *dl = self.pendingDeepLink;
            self.pendingDeepLink = nil;
            [self dispatchEventName:@"tenglish-deep-link" payload:dl toWebView:self.webView];
        }
        [self emitDetectedVieneuIfReady];
        return;
    }

    if ([action isEqualToString:@"getMcpBridgeStatus"]) {
        [self handleGetMcpBridgeStatus:dict fromWebView:message.webView];
        return;
    }

    if ([action isEqualToString:@"startNativeSpeechCapture"]) {
        [self handleStartNativeSpeechCapture:dict fromWebView:message.webView];
        return;
    }

    if ([action isEqualToString:@"stopNativeSpeechCapture"]) {
        [self handleStopNativeSpeechCapture:dict];
        return;
    }

    if ([action isEqualToString:@"readClipboard"]) {
        [self handleReadClipboard:dict fromWebView:message.webView];
        return;
    }

    if ([action isEqualToString:@"openExternalUrl"]) {
        [self handleOpenExternalUrl:dict fromWebView:message.webView];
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
    self.popoverWebView.navigationDelegate = self;
    [self.popoverWebView setValue:@NO forKey:@"drawsBackground"];
    [self.popoverWebView loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@"tenglish://app/index.html?mode=menubar"]]];
    popVC.view = self.popoverWebView;

    self.popover = [[NSPopover alloc] init];
    self.popover.contentSize = NSMakeSize(364, 480);
    self.popover.behavior = NSPopoverBehaviorTransient;
    self.popover.appearance = [NSAppearance appearanceNamed:(self.lightMode ? NSAppearanceNameAqua : NSAppearanceNameDarkAqua)];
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
    self.inboxWatcherFd = -1;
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
    [self.window setFrameAutosaveName:@"TEnglishMainWindow"];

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
    self.webView.navigationDelegate = self;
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
    if (self.globalHotkeyEnabled) {
        [self registerGlobalHotkey];
    }
    __weak TEnglishAppDelegate *weakLaunchSelf = self;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        TEnglishAppDelegate *strongSelf = weakLaunchSelf;
        if (!strongSelf) return;
        NSInteger detected = [strongSelf probeLocalVieneuPorts];
        if (detected > 0) {
            dispatch_async(dispatch_get_main_queue(), ^{
                strongSelf.detectedVieneuPort = detected;
                [strongSelf emitDetectedVieneuIfReady];
            });
        }
    });
    [self startMcpInboxWatcher];
    self.mcpInboxTimer = [NSTimer scheduledTimerWithTimeInterval:5.0
                                                          target:self
                                                        selector:@selector(pollMcpInbox)
                                                        userInfo:nil
                                                         repeats:YES];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    [self unregisterGlobalHotkey];
    [self stopMcpInboxWatcher];
    [self.mcpInboxTimer invalidate];
    self.mcpInboxTimer = nil;
    [self teardownNativeSpeechCaptureEmitEnded:NO];
    [self dismissVocabHud];
    if (self.vieneuStderrPipe) {
        self.vieneuStderrPipe.fileHandleForReading.readabilityHandler = nil;
        self.vieneuStderrPipe = nil;
    }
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

static int32_t TEnglishGlobalHotKeyCallback(void *nextHandler, void *theEvent, void *userData) {
    (void)nextHandler;
    (void)theEvent;
    TEnglishAppDelegate *delegate = (__bridge TEnglishAppDelegate *)userData;
    if (delegate) {
        [delegate handleGlobalHotkeyPressed];
    }
    return 0;
}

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
