export const CHAT_CONTRACT = 'CHAT_CONTRACT';

export interface IChatContract {
  sendSystemMessage(roomId: string, message: string): Promise<void>;
  createRoom(
    buyerId: string,
    vendorId: string,
    shopId: string,
    type: string,
    orderId?: string,
  ): Promise<string>;
}
