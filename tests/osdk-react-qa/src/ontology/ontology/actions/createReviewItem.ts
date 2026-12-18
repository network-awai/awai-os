import type {
  ActionDefinition,
  ActionMetadata,
  ActionParam,
  ActionReturnTypeForOptions,
  ApplyActionOptions,
  ApplyBatchActionOptions,
} from '@osdk/client';
import { $osdkMetadata } from '../../OntologyMetadata.js';

export namespace createReviewItem {
  // Represents the definition of the parameters for the action
  export type ParamsDefinition = {
    actorKind: {
      displayName: 'ScreenId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    appId: {
      displayName: 'ScreenId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    criterion: {
      displayName: 'ScreenId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    recordedAt: {
      displayName: 'UpdatedAt';
      multiplicity: false;
      nullable: true;
      type: 'timestamp';
    };
    reviewId: {
      displayName: 'ScreenId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    screenId: {
      displayName: 'ScreenId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    summary: {
      displayName: 'ScreenId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
    verdict: {
      displayName: 'ScreenId';
      multiplicity: false;
      nullable: true;
      type: 'string';
    };
  };

  /**
   * Record a structured human or AI-agent UI/UX evaluation finding for an Itonami app screen.
   */
  export interface Params {
    readonly actorKind?: ActionParam.PrimitiveType<'string'> | null;

    readonly appId?: ActionParam.PrimitiveType<'string'> | null;

    readonly criterion?: ActionParam.PrimitiveType<'string'> | null;

    readonly recordedAt?: ActionParam.PrimitiveType<'timestamp'> | null;

    readonly reviewId?: ActionParam.PrimitiveType<'string'> | null;

    readonly screenId?: ActionParam.PrimitiveType<'string'> | null;

    readonly summary?: ActionParam.PrimitiveType<'string'> | null;

    readonly verdict?: ActionParam.PrimitiveType<'string'> | null;
  }

  // Represents a fqn of the action
  export interface Signatures {
    /**
     * Record a structured human or AI-agent UI/UX evaluation finding for an Itonami app screen.
     */
    applyAction<OP extends ApplyActionOptions>(
      args: createReviewItem.Params,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;

    batchApplyAction<OP extends ApplyBatchActionOptions>(
      args: ReadonlyArray<createReviewItem.Params>,
      options?: OP,
    ): Promise<ActionReturnTypeForOptions<OP>>;
  }
}

/**
 * Record a structured human or AI-agent UI/UX evaluation finding for an Itonami app screen.
 *
 * **Note on null values:** _For optional parameters, explicitly providing a null value instead of undefined
 * can change the behavior of the applied action. If prefills are configured, null prevents them
 * from being applied. If a parameter modifies an object's property, null will clear the data from
 * the object, whereas undefined would not modify that property._
 * @param {ActionParam.PrimitiveType<"string">} [actorKind]
 * @param {ActionParam.PrimitiveType<"string">} [appId]
 * @param {ActionParam.PrimitiveType<"string">} [criterion]
 * @param {ActionParam.PrimitiveType<"timestamp">} [recordedAt]
 * @param {ActionParam.PrimitiveType<"string">} [reviewId]
 * @param {ActionParam.PrimitiveType<"string">} [screenId]
 * @param {ActionParam.PrimitiveType<"string">} [summary]
 * @param {ActionParam.PrimitiveType<"string">} [verdict]
 */
export interface createReviewItem extends ActionDefinition<createReviewItem.Signatures> {
  __DefinitionMetadata?: {
    apiName: 'createReviewItem';
    description: 'Record a structured human or AI-agent UI/UX evaluation finding for an Itonami app screen.';
    displayName: 'Create Review Item';
    modifiedEntities: {
      ItonamiReviewItem: {
        created: true;
        modified: false;
      };
    };
    parameters: createReviewItem.ParamsDefinition;
    rid: 'ri.action.create-review-item';
    status: 'ACTIVE';
    type: 'action';
    unsanitizedApiName: 'create-review-item';

    signatures: createReviewItem.Signatures;
  };
  apiName: 'createReviewItem';
  type: 'action';
  unsanitizedApiName: 'create-review-item';
  osdkMetadata: typeof $osdkMetadata;
}

export const createReviewItem: createReviewItem = {
  apiName: 'createReviewItem',
  type: 'action',
  unsanitizedApiName: 'create-review-item',
  osdkMetadata: $osdkMetadata,
};
