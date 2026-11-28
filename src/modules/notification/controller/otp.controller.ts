import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { InternalAuthGuard } from '../../auth/internal-auth.guard.js';
import { OtpService } from '../service/otp.service.js';
import { ResendOtpDto, SendOtpDto, VerifyOtpDto } from '../dto/otp.dto.js';

@Controller('notifications/otp')
@UseGuards(InternalAuthGuard, ThrottlerGuard)
export class OtpController {
  constructor(private readonly otpService: OtpService) {}
  @Post('send')
  @HttpCode(HttpStatus.OK)
  sendOtp(@Body() dto: SendOtpDto) {
    return this.otpService.sendOtp(dto);
  }
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  verifyOtp(@Body() dto: VerifyOtpDto) {
    return this.otpService.verifyOtp(dto);
  }
  @Post('resend')
  @HttpCode(HttpStatus.OK)
  resendOtp(@Body() dto: ResendOtpDto) {
    return this.otpService.resendOtp(dto);
  }
}
