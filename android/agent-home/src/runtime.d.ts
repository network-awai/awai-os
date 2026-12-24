// Home's call sites for the external, pinned kotoba-client-runtime.js.
// The Android builder supplies runtime.js. No client code or approvals live here.
import type { Result, webDescriptor } from "./web.ts";
import type { describeNearby } from "./nearby.ts";

type ConsentHost = {destroy():void};
type Nearby = ReturnType<typeof describeNearby>;
type NearbyPayload = {bearer:"nsd";peer?:string;data?:string};
type Common = {
  requestedCapabilities:string[];
  hostSupportedOperations:[string,string,string][];
  app:{name:string;provider:string};
  consentHost:ConsentHost;
};
export function createClientConsentHost(options:{locale:string}):ConsentHost;
export function createClientOperationBroker(options:Common&{
  runtime:typeof webDescriptor;
  approvedOperations:typeof webDescriptor.operations;
}):{
  invoke(selector:{capability:string;service:string;operation:"read-document"},
    payload:{input:string;init:{method:"GET"}},options:{signal:AbortSignal}):Promise<Result>;
};
export function createClientOperationBroker(options:Common&{
  runtime:Nearby;
  approvedOperations:Nearby["operations"];
  peerAdapters:Record<string,Record<string,(call:{payload:NearbyPayload;signal:AbortSignal})=>Promise<Record<string,unknown>>>>;
}):{
  invoke(selector:{capability:string;service:string;operation:string},payload:NearbyPayload,options:object):Promise<Record<string,unknown>>;
};
