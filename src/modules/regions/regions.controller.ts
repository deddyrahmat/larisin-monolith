import { Controller, Get, Param, Query } from '@nestjs/common';
import { RegionsService } from './regions.service.js';

@Controller('regions')
export class RegionsController {
  constructor(private readonly regionsService: RegionsService) {}

  @Get('provinces')
  async getProvinces() {
    return this.regionsService.getProvinces();
  }

  @Get('regencies/:provinceCode')
  async getRegencies(@Param('provinceCode') provinceCode: string) {
    return this.regionsService.getRegencies(provinceCode);
  }

  @Get('districts/:regencyCode')
  async getDistricts(@Param('regencyCode') regencyCode: string) {
    return this.regionsService.getDistricts(regencyCode);
  }

  @Get('villages/:districtCode')
  async getVillages(@Param('districtCode') districtCode: string) {
    return this.regionsService.getVillages(districtCode);
  }
}
