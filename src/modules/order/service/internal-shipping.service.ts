import { Injectable, BadRequestException } from '@nestjs/common';

export interface InternalShippingCostRequest {
  origin: string;
  destination: string;
  weight: number;
  courier: string;
}

export interface InternalShippingCostResponse {
  costs: Array<{
    service: string;
    description: string;
    cost: Array<{
      value: number;
      etd: string;
      note: string;
    }>;
  }>;
}

@Injectable()
export class InternalShippingService {
  private readonly MOCK_PROVINCES = [
    { province_id: '1', province: 'DKI Jakarta' },
    { province_id: '2', province: 'Jawa Barat' },
    { province_id: '3', province: 'Jawa Tengah' },
    { province_id: '4', province: 'DI Yogyakarta' },
    { province_id: '5', province: 'Jawa Timur' },
    { province_id: '6', province: 'Banten' },
    { province_id: '7', province: 'Bali' },
  ];

  private readonly MOCK_CITIES = [
    {
      city_id: '153',
      province_id: '1',
      type: 'Kota',
      city_name: 'Jakarta Selatan',
      postal_code: '12110',
    },
    {
      city_id: '154',
      province_id: '1',
      type: 'Kota',
      city_name: 'Jakarta Pusat',
      postal_code: '10110',
    },
    {
      city_id: '114',
      province_id: '2',
      type: 'Kota',
      city_name: 'Bandung',
      postal_code: '40111',
    },
    {
      city_id: '78',
      province_id: '2',
      type: 'Kota',
      city_name: 'Bogor',
      postal_code: '16110',
    },
    {
      city_id: '399',
      province_id: '3',
      type: 'Kota',
      city_name: 'Semarang',
      postal_code: '50111',
    },
    {
      city_id: '501',
      province_id: '4',
      type: 'Kota',
      city_name: 'Yogyakarta',
      postal_code: '55111',
    },
    {
      city_id: '444',
      province_id: '5',
      type: 'Kota',
      city_name: 'Surabaya',
      postal_code: '60111',
    },
    {
      city_id: '278',
      province_id: '5',
      type: 'Kota',
      city_name: 'Malang',
      postal_code: '65111',
    },
    {
      city_id: '456',
      province_id: '6',
      type: 'Kota',
      city_name: 'Tangerang',
      postal_code: '15111',
    },
    {
      city_id: '115',
      province_id: '7',
      type: 'Kota',
      city_name: 'Denpasar',
      postal_code: '80111',
    },
  ];

  async getProvinces(): Promise<any> {
    return {
      cekongkir: {
        results: this.MOCK_PROVINCES,
      },
    };
  }

  async getCities(provinceId: string): Promise<any> {
    const cities = provinceId
      ? this.MOCK_CITIES.filter((c) => c.province_id === provinceId)
      : this.MOCK_CITIES;

    return {
      cekongkir: {
        results: cities,
      },
    };
  }

  async getShippingCost(
    request: InternalShippingCostRequest,
  ): Promise<InternalShippingCostResponse> {
    const { origin, destination, weight, courier } = request;

    // Validasi input
    if (!origin || !destination || !weight || !courier) {
      throw new BadRequestException(
        'Origin, destination, weight, and courier are required',
      );
    }

    const lowerCourier = courier.toLowerCase();

    // Kalkulasi ongkir: base 10.000, + 5.000/kg
    const weightInKg = Math.ceil(weight / 1000) || 1;
    let baseCost = 10000 + weightInKg * 5000;

    // Tambah beda kota
    if (origin !== destination) {
      baseCost += 10000;
    }

    const services = [];

    // Jika JNE
    if (lowerCourier === 'jne' || lowerCourier === 'standard') {
      services.push({
        service: 'REG',
        description: 'Layanan Reguler',
        cost: [{ value: baseCost, etd: '2-3', note: '' }],
      });
      services.push({
        service: 'YES',
        description: 'Yakin Esok Sampai',
        cost: [{ value: baseCost + 10000, etd: '1-1', note: '' }],
      });
    } else if (lowerCourier === 'pos') {
      services.push({
        service: 'Pos Reguler',
        description: 'Pos Reguler',
        cost: [{ value: baseCost - 2000, etd: '3-4', note: '' }],
      });
    } else if (lowerCourier === 'tiki') {
      services.push({
        service: 'ECO',
        description: 'Economy Service',
        cost: [{ value: baseCost - 3000, etd: '4-5', note: '' }],
      });
      services.push({
        service: 'REG',
        description: 'Regular Service',
        cost: [{ value: baseCost, etd: '2-3', note: '' }],
      });
    } else {
      // Default / Any other courier
      services.push({
        service: 'REG',
        description: 'Layanan Standar',
        cost: [{ value: baseCost, etd: '2-4', note: '' }],
      });
    }

    return { costs: services };
  }
}
