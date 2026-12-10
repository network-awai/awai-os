import type { PropertyDef as $PropertyDef } from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';
import type { $ExpectedClientVersion } from '../../OntologyMetadata.js';
import type { ItonamiAppScreen } from './ItonamiAppScreen.js';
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

export namespace ItonamiReviewItem {
  export type PropertyKeys =
    'actorKind' | 'appId' | 'criterion' | 'recordedAt' | 'reviewId' | 'screenId' | 'summary' | 'verdict';

  export interface Links {
    readonly screen: $SingleLinkAccessor<ItonamiAppScreen>;
  }

  export interface Props {
    /**
     *   property status: active
     *
     *   display name: 'ScreenId'
     */
    readonly actorKind: $PropType['string'] | undefined;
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
    readonly criterion: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'UpdatedAt'
     */
    readonly recordedAt: $PropType['timestamp'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ScreenId'
     */
    readonly reviewId: $PropType['string'];
    /**
     *   property status: active
     *
     *   display name: 'ScreenId'
     */
    readonly screenId: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ScreenId'
     */
    readonly summary: $PropType['string'] | undefined;
    /**
     *   property status: active
     *
     *   display name: 'ScreenId'
     */
    readonly verdict: $PropType['string'] | undefined;
  }
  export type StrictProps = Props;

  export interface ObjectSet extends $ObjectSet<ItonamiReviewItem, ItonamiReviewItem.ObjectSet> {}

  export type OsdkInstance<
    OPTIONS extends never | '$rid' = never,
    K extends keyof ItonamiReviewItem.Props = keyof ItonamiReviewItem.Props,
  > = $Osdk.Instance<ItonamiReviewItem, OPTIONS, K>;

  /** @deprecated use OsdkInstance */
  export type OsdkObject<
    OPTIONS extends never | '$rid' = never,
    K extends keyof ItonamiReviewItem.Props = keyof ItonamiReviewItem.Props,
  > = OsdkInstance<OPTIONS, K>;
}

export interface ItonamiReviewItem extends $ObjectTypeDefinition {
  osdkMetadata: typeof $osdkMetadata;
  type: 'object';
  apiName: 'ItonamiReviewItem';
  primaryKeyApiName: 'reviewId';
  primaryKeyType: 'string';
  __DefinitionMetadata?: {
    objectSet: ItonamiReviewItem.ObjectSet;
    props: ItonamiReviewItem.Props;
    linksType: ItonamiReviewItem.Links;
    strictProps: ItonamiReviewItem.StrictProps;
    requiredProps: 'reviewId';
    apiName: 'ItonamiReviewItem';
    description: undefined;
    displayName: 'Itonami Review Item';
    icon: {
      type: 'blueprint';
      color: '#2D72D2';
      name: 'cube';
    };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {
      screen: $ObjectMetadata.Link<ItonamiAppScreen, false>;
    };
    pluralDisplayName: '';
    primaryKeyApiName: 'reviewId';
    primaryKeyType: 'string';
    properties: {
      /**
       *   property status: active
       *
       *   display name: 'ScreenId'
       */
      actorKind: $PropertyDef<'string', 'nullable', 'single'>;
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
      criterion: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'UpdatedAt'
       */
      recordedAt: $PropertyDef<'timestamp', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ScreenId'
       */
      reviewId: $PropertyDef<'string', 'non-nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ScreenId'
       */
      screenId: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ScreenId'
       */
      summary: $PropertyDef<'string', 'nullable', 'single'>;
      /**
       *   property status: active
       *
       *   display name: 'ScreenId'
       */
      verdict: $PropertyDef<'string', 'nullable', 'single'>;
    };
    rid: 'ri.ItonamiReviewItem';
    status: 'ACTIVE';
    titleProperty: 'summary';
    type: 'object';
    visibility: undefined;
  };
}

export const ItonamiReviewItem = {
  type: 'object',
  apiName: 'ItonamiReviewItem',
  osdkMetadata: $osdkMetadata,
  primaryKeyApiName: 'reviewId',
  primaryKeyType: 'string',
  internalDoNotUseMetadata: {
    rid: 'ri.ItonamiReviewItem',
  },
} satisfies ItonamiReviewItem & { internalDoNotUseMetadata: { rid: string } } as ItonamiReviewItem;
