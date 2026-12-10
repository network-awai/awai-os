import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { ItonamiReviewItem } from './ItonamiReviewItem.js';
import type {
  PropertyKeys as $PropertyKeys,
  ObjectTypeDefinition as $ObjectTypeDefinition,
  ObjectMetadata as $ObjectMetadata,
} from '@osdk/client';
import type {
  ObjectSet as $ObjectSet,
  Osdk as $Osdk,
  OsdkObject as $OsdkObject,
  PropertyValueWireToClient as $PropType,
  SingleLinkAccessor as $SingleLinkAccessor,
} from '@osdk/client';

export namespace ItonamiAppScreen {
  export type PropertyKeys = 'appId' | 'designSpecSha' | 'screenId' | 'status' | 'surfaceKind' | 'title' | 'updatedAt';

  export interface Links {
    readonly reviews: ItonamiReviewItem.ObjectSet;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'ScreenId'
     */
    readonly appId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ScreenId'
     */
    readonly designSpecSha: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ScreenId'
     */
    readonly screenId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'ScreenId'
     */
    readonly status: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ScreenId'
     */
    readonly surfaceKind: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ScreenId'
     */
    readonly title: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'UpdatedAt'
     */
    readonly updatedAt: $PropType['timestamp'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<ItonamiAppScreen, ItonamiAppScreen.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof ItonamiAppScreen.Props = keyof ItonamiAppScreen.Props,
  > = $Osdk.Instance<ItonamiAppScreen, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof ItonamiAppScreen.Props = keyof ItonamiAppScreen.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface ItonamiAppScreen extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'ItonamiAppScreen';
  primaryKeyApiName: 'screenId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: ItonamiAppScreen.ObjectSet;
    props: ItonamiAppScreen.Props;
    linksType: ItonamiAppScreen.Links;
    strictProps: ItonamiAppScreen.StrictProps;
    requiredProps: 'screenId';
    apiName: 'ItonamiAppScreen';
    description: undefined;
    displayName: 'Itonami App Screen';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      reviews: $ObjectMetadata.Link<ItonamiReviewItem, true>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'screenId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'ScreenId'
       */
      appId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ScreenId'
       */
      designSpecSha: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ScreenId'
       */
      screenId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ScreenId'
       */
      status: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ScreenId'
       */
      surfaceKind: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ScreenId'
       */
      title: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'UpdatedAt'
       */
      updatedAt: $PropertyDef<'timestamp', 'nullable', 'single'>;
    };
    rid: 'ri.ItonamiAppScreen';
    status: 'ACTIVE';
    titleProperty: 'title';
    type: 'object';
    visibility: undefined;
  };
}

export const ItonamiAppScreen = {
  type: 'object',
  apiName: 'ItonamiAppScreen',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'screenId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.ItonamiAppScreen',
  },
} satisfies ItonamiAppScreen & { internalDoNotUseMetadata: { rid: string } } as ItonamiAppScreen;
