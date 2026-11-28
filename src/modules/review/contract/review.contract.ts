export const REVIEW_CONTRACT = 'REVIEW_CONTRACT';

export interface IReviewContract {
  getProductRatingAggregate(productId: string): Promise<any | null>;
}
