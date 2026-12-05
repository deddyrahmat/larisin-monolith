import { DynamicModule, Module, Provider } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { HttpModule, HttpService } from '@nestjs/axios';
import { FileGatewayAdapter } from './file-gateway.adapter.js';
import { FILE_STORAGE_PORT } from '../../ports/file-storage.port.js';
import { FileUploaderService } from './file-uploader.service.js';
import { MediaUploadRateLimiter } from './media-upload-rate-limiter.service.js';

@Module({
  imports: [ConfigModule, HttpModule],
})
export class FileGatewayModule {
  /**
   * Daftarkan File Gateway untuk modul spesifik dengan token tertentu
   * @param tokenEnvKey Kunci variabel env untuk token modul (contoh: 'PRODUCT_FILE_GATEWAY_TOKEN')
   */
  static register(tokenEnvKey: string): DynamicModule {
    const fileStorageProvider: Provider = {
      provide: FILE_STORAGE_PORT,
      useFactory: (configService: ConfigService, httpService: HttpService) => {
        const baseUrl = configService.get<string>('FILE_GATEWAY_BASE_URL');
        // P1-6: Strict least-privilege token isolation — NEVER fall back to another
        // module's File Gateway token. Fail fast on boot if the module's own env var is missing.
        const token = configService.get<string>(tokenEnvKey)?.trim();

        if (!baseUrl) {
          throw new Error(
            'FILE_GATEWAY_BASE_URL is not defined in environment variables',
          );
        }

        if (!token) {
          throw new Error(
            `File gateway token for env key ${tokenEnvKey} is missing! Configure ${tokenEnvKey} explicitly without cross-module fallback.`,
          );
        }

        return new FileGatewayAdapter(baseUrl, token, httpService);
      },
      inject: [ConfigService, HttpService],
    };

    return {
      module: FileGatewayModule,
      providers: [fileStorageProvider, FileUploaderService, MediaUploadRateLimiter],
      exports: [fileStorageProvider, FileUploaderService, MediaUploadRateLimiter],
    };
  }
}
