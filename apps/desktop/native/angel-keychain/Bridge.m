// Loaded only by Electron main. All blocking work runs off the JS thread.
#import <Foundation/Foundation.h>
#import <xpc/xpc.h>
#include <node_api.h>
#include "Identity.h"

typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    char operation[8];
    char value[MAX_RECORD + 1];
    size_t length;
    BOOL ok;
} Request;

static void execute(napi_env env, void *context) {
    @autoreleasepool {
        Request *request = context;
        xpc_connection_t connection = xpc_connection_create(SERVICE_ID, NULL);
        if (!connection || xpc_connection_set_peer_code_signing_requirement(connection, SERVICE_REQUIREMENT)) return;
        xpc_connection_set_event_handler(connection, ^(xpc_object_t event) {});
        xpc_connection_resume(connection);
        xpc_object_t message = xpc_dictionary_create(NULL, NULL, 0);
        xpc_dictionary_set_string(message, "operation", request->operation);
        if (request->length) xpc_dictionary_set_data(message, "value", request->value, request->length);
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block xpc_object_t response = NULL;
        xpc_connection_send_message_with_reply(connection, message, dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0),
            ^(xpc_object_t reply) { response = reply; dispatch_semaphore_signal(done); });
        long timeout = dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 165 * NSEC_PER_SEC));
        xpc_connection_cancel(connection);
        if (timeout || !response || xpc_get_type(response) != XPC_TYPE_DICTIONARY) return;
        xpc_object_t status = xpc_dictionary_get_value(response, "status");
        if (!status || xpc_get_type(status) != XPC_TYPE_INT64 || xpc_int64_get_value(status) != 0) return;
        size_t length = 0;
        const void *data = xpc_dictionary_get_data(response, "value", &length);
        if (length > MAX_RECORD) return;
        if (data && length) memcpy(request->value, data, length);
        request->length = length;
        request->ok = YES;
    }
}

static void complete(napi_env env, napi_status status, void *context) {
    Request *request = context;
    napi_value result;
    napi_get_null(env, &result);
    if (status == napi_ok && request->ok && (!request->length ||
        napi_create_string_utf8(env, request->value, request->length, &result) == napi_ok)) {
        napi_resolve_deferred(env, request->deferred, result);
    } else {
        napi_create_string_utf8(env, "Angel Keychain unavailable", NAPI_AUTO_LENGTH, &result);
        napi_reject_deferred(env, request->deferred, result);
    }
    napi_delete_async_work(env, request->work);
    memset_s(request, sizeof(*request), 0, sizeof(*request));
    free(request);
}

static napi_value exchange(napi_env env, napi_callback_info info) {
    size_t argc = 2, opSize = 0, size = 0;
    napi_value args[2], promise, name;
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 2 ||
        napi_get_value_string_utf8(env,args[0],NULL,0,&opSize) != napi_ok || opSize >= 8 ||
        napi_get_value_string_utf8(env,args[1],NULL,0,&size) != napi_ok || size > MAX_RECORD) {
        napi_throw_type_error(env, NULL, "Invalid Angel Keychain operation");
        return NULL;
    }
    Request *request = calloc(1, sizeof(Request));
    if (!request || napi_get_value_string_utf8(env,args[0],request->operation,8,NULL) != napi_ok ||
        napi_get_value_string_utf8(env,args[1],request->value,sizeof(request->value),&request->length) != napi_ok ||
        napi_create_promise(env,&request->deferred,&promise) != napi_ok ||
        napi_create_string_utf8(env,"AngelKeychain",NAPI_AUTO_LENGTH,&name) != napi_ok ||
        napi_create_async_work(env,NULL,name,execute,complete,request,&request->work) != napi_ok ||
        napi_queue_async_work(env,request->work) != napi_ok) {
        if (request) {
            if (request->work) napi_delete_async_work(env,request->work);
            memset_s(request, sizeof(*request), 0, sizeof(*request));
            free(request);
        }
        napi_throw_error(env,NULL,"Angel Keychain unavailable");
        return NULL;
    }
    return promise;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    napi_create_function(env,"exchange",NAPI_AUTO_LENGTH,exchange,NULL,&fn);
    napi_set_named_property(env,exports,"exchange",fn);
    return exports;
}
