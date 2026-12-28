// No command-line mode, file paths, network listener or caller-selected Keychain keys.
#import <AppKit/AppKit.h>
#import <Security/Security.h>
#import <xpc/xpc.h>
#import "Identity.h"

static OSStatus perform(xpc_object_t message, xpc_object_t reply) {
    NSDictionary *key = @{(__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
                          (__bridge id)kSecAttrService: @"com.angelagency.harness.oauth.v1",
                          (__bridge id)kSecAttrAccount: @"angel/oauth/gateway-desktop-authentik"};
    const char *op = xpc_dictionary_get_string(message, "operation");
    if (!op) return errSecParam;
    if (!strcmp(op, "read")) {
        NSMutableDictionary *query = [key mutableCopy];
        query[(__bridge id)kSecReturnData] = @YES;
        query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
        CFTypeRef value = NULL;
        OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &value);
        if (status == errSecItemNotFound) return errSecSuccess;
        if (status != errSecSuccess) return status;
        NSData *data = CFBridgingRelease(value);
        if (!data.length || data.length > MAX_RECORD) return errSecDecode;
        xpc_dictionary_set_data(reply, "value", data.bytes, data.length);
        return errSecSuccess;
    }
    if (!strcmp(op, "erase")) {
        OSStatus status = SecItemDelete((__bridge CFDictionaryRef)key);
        return status == errSecItemNotFound ? errSecSuccess : status;
    }
    if (strcmp(op, "write")) return errSecParam;
    size_t length = 0;
    const void *bytes = xpc_dictionary_get_data(message, "value", &length);
    if (!bytes || !length || length > MAX_RECORD) return errSecParam;
    NSData *data = [NSData dataWithBytes:bytes length:length];
    NSDictionary *values = @{(__bridge id)kSecValueData: data};
    OSStatus status = SecItemUpdate((__bridge CFDictionaryRef)key, (__bridge CFDictionaryRef)values);
    if (status != errSecItemNotFound) return status;
    NSMutableDictionary *item = [key mutableCopy];
    [item addEntriesFromDictionary:values];
    return SecItemAdd((__bridge CFDictionaryRef)item, NULL);
}

static void acceptClient(xpc_connection_t peer) {
    if (xpc_connection_set_peer_code_signing_requirement(peer, CLIENT_REQUIREMENT) != 0) {
        xpc_connection_cancel(peer);
        return;
    }
    xpc_connection_set_event_handler(peer, ^(xpc_object_t message) {
        @autoreleasepool {
            if (xpc_get_type(message) != XPC_TYPE_DICTIONARY) return;
            xpc_object_t reply = xpc_dictionary_create_reply(message);
            if (!reply) return;
            // Electron Node mode uses the same executable but isn't the running GUI app.
            NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:xpc_connection_get_pid(peer)];
            BOOL gui = [app.bundleIdentifier isEqualToString:@"ru.angelagency.angel"] &&
                       app.activationPolicy == NSApplicationActivationPolicyRegular;
            OSStatus status = gui ? perform(message, reply) : errSecAuthFailed;
            xpc_dictionary_set_int64(reply, "status", status);
            xpc_connection_send_message(peer, reply);
        }
    });
    xpc_connection_resume(peer);
}

int main(void) {
    xpc_main(acceptClient);
}
