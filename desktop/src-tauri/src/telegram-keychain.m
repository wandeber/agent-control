#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>

static BOOL matches(id value, NSString *pattern) {
    if (![value isKindOfClass:NSString.class] || [value length] > 64) return NO;
    NSRange match = [value rangeOfString:pattern options:NSRegularExpressionSearch];
    return match.location == 0 && match.length == [value length];
}

static char *keychainFailure(OSStatus status) {
    if (status == errSecInteractionNotAllowed || status == errSecAuthFailed ||
        status == errSecUserCanceled || status == errSecNoAccessForItem) {
        return strdup("{\"ok\":false,\"authorizationRequired\":true}");
    }
    return NULL;
}

static OSStatus keychainOperation(NSDictionary *query, NSString *operation, BOOL interactive, CFTypeRef *result) {
    // This item lives in the file-based Keychain. Its legacy ACL can show UI
    // even with a noninteractive LAContext. The native supervisor serializes these operations.
    Boolean previous;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    OSStatus status = SecKeychainGetUserInteractionAllowed(&previous);
    if (status != errSecSuccess) return status;
    if (previous != interactive) {
        status = SecKeychainSetUserInteractionAllowed(interactive);
        if (status != errSecSuccess) return status;
    }
    if ([operation isEqual:@"write"]) status = SecItemAdd((__bridge CFDictionaryRef)query, NULL);
    else if ([operation isEqual:@"remove"]) status = SecItemDelete((__bridge CFDictionaryRef)query);
    else status = SecItemCopyMatching((__bridge CFDictionaryRef)query, result);
    if (previous != interactive) SecKeychainSetUserInteractionAllowed(previous);
#pragma clang diagnostic pop
    return status;
}

char *ac_telegram_registration(const char *input) {
    @autoreleasepool {
        NSDictionary *request = [NSJSONSerialization JSONObjectWithData:
            [NSData dataWithBytes:input length:strlen(input)] options:0 error:nil];
        if (![request isKindOfClass:NSDictionary.class] || !matches(request[@"account"], @"[a-f0-9]{64}")) return NULL;

        NSString *operation = request[@"operation"];
        BOOL interactive = [operation isEqual:@"authorize"];
        NSMutableDictionary *query = [@{
            (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
            (__bridge id)kSecAttrService: @"com.wandeber.agent-control.telegram-registration",
            (__bridge id)kSecAttrAccount: request[@"account"]
        } mutableCopy];
        if (!interactive) {
            LAContext *context = [[LAContext alloc] init];
            context.interactionNotAllowed = YES;
            query[(__bridge id)kSecUseAuthenticationContext] = context;
        }

        if ([operation isEqual:@"read"] || interactive) {
            query[(__bridge id)kSecReturnData] = @YES;
            CFTypeRef data = NULL;
            OSStatus status = keychainOperation(query, operation, interactive, &data);
            if (status == errSecItemNotFound) return strdup("{\"ok\":true,\"project\":null}");
            NSData *stored = CFBridgingRelease(data);
            if (status != errSecSuccess) return keychainFailure(status);
            if (![stored isKindOfClass:NSData.class] || stored.length > 256) return NULL;
            id project = [NSJSONSerialization JSONObjectWithData:stored options:0 error:nil];
            if (![project isKindOfClass:NSDictionary.class]) return NULL;
            NSData *result = [NSJSONSerialization dataWithJSONObject:@{@"ok": @YES, @"project": project} options:0 error:nil];
            NSString *json = [[NSString alloc] initWithData:result encoding:NSUTF8StringEncoding];
            return json ? strdup(json.UTF8String) : NULL;
        }

        if ([operation isEqual:@"write"]) {
            id project = request[@"project"];
            if (![project isKindOfClass:NSDictionary.class] || !matches(project[@"apiId"], @"[1-9][0-9]{0,9}") ||
                !matches(project[@"apiHash"], @"[a-fA-F0-9]{32}")) return NULL;
            NSData *data = [NSJSONSerialization dataWithJSONObject:@{@"apiId": project[@"apiId"], @"apiHash": project[@"apiHash"]}
                options:0 error:nil];
            if (!data) return NULL;
            query[(__bridge id)kSecValueData] = data;
            query[(__bridge id)kSecAttrLabel] = @"Agent Control Telegram registration";
            OSStatus status = keychainOperation(query, operation, NO, NULL);
            return status == errSecSuccess ? strdup("{\"ok\":true}") : keychainFailure(status);
        }

        if ([operation isEqual:@"remove"]) {
            OSStatus status = keychainOperation(query, operation, NO, NULL);
            if (status == errSecSuccess || status == errSecItemNotFound) return strdup("{\"ok\":true}");
            return keychainFailure(status);
        }
        return NULL;
    }
}

void ac_free_telegram_registration(char *result) {
    free(result);
}
