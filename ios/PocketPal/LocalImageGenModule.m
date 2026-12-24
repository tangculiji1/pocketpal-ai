#import <React/RCTBridgeModule.h>
@interface RCT_EXTERN_MODULE(LocalImageGenModule, NSObject)
RCT_EXTERN_METHOD(modelStatus:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(downloadModel:(NSString *)url resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(deleteModel:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(generate:(NSString *)prompt negativePrompt:(NSString *)negativePrompt referencePath:(NSString *)referencePath strength:(double)strength steps:(NSInteger)steps resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end
