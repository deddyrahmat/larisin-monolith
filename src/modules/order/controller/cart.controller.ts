import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
  Request,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { CartService } from '../service/cart.service.js';
import { CreateCartItemDto, UpdateCartItemDto } from '../dto/cart.dto.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';

@Controller('cart')
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  async getCart(@Request() req: any) {
    return await this.cartService.getCartByUserId(req.user.id);
  }

  @Post('items')
  @UseGuards(JwtAuthGuard)
  async addItem(
    @Request() req: any,
    @Body() createCartItemDto: CreateCartItemDto,
  ) {
    return await this.cartService.addItemToCart(req.user.id, createCartItemDto);
  }

  @Patch('items/:itemId')
  @UseGuards(JwtAuthGuard)
  async updateItem(
    @Request() req: any,
    @Param('itemId') itemId: string,
    @Body() updateCartItemDto: UpdateCartItemDto,
  ) {
    return await this.cartService.updateCartItem(
      req.user.id,
      itemId,
      updateCartItemDto,
    );
  }

  @Delete('items/unavailable')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async removeUnavailableItems(@Request() req: any) {
    return await this.cartService.removeUnavailableItems(req.user.id);
  }

  @Delete('items/:itemId')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeItem(@Request() req: any, @Param('itemId') itemId: string) {
    return await this.cartService.removeCartItem(req.user.id, itemId);
  }

  @Delete()
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async clearCart(@Request() req: any) {
    return await this.cartService.clearCart(req.user.id);
  }
}
