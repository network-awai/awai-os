// Home's call site for the external, pinned kotoba-client-runtime.js.
// The Android builder supplies runtime.js. No client code or approvals live here.
import type { Result, webDescriptor } from "./web.ts";

type ConsentHost = {destroy():void};
export function createClientConsentHost(options:{locale:string}):ConsentHost;
export function createClientOperationBroker(options:{
  runtime:typeof webDescriptor;
  requestedCapabilities:string[];
  approvedOperations:typeof webDescriptor.operations;
  hostSupportedOperations:[string,string,string][];
  app:{name:string;provider:string};
  consentHost:ConsentHost;
}):{
  invoke(selector:{capability:string;service:string;operation:"read-document"},
    payload:{input:string;init:{method:"GET"}},options:{signal:AbortSignal}):Promise<Result>;
};
