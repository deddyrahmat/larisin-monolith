export class AddressEntity {
  id!: string;
  userId!: string;
  label!: string;
  fullName!: string;
  phoneNumber!: string;
  province!: string;
  city!: string;
  district!: string;
  village!: string;
  provinceCode!: string | null;
  cityCode!: string | null;
  districtCode!: string | null;
  villageCode!: string | null;
  shippingGatewayCityId!: string | null;
  postalCode!: string;
  detail!: string;
  note!: string | null;
  isDefault!: boolean;
  createdAt!: Date;
  updatedAt!: Date;

  constructor(partial: Partial<AddressEntity>) {
    Object.assign(this, partial);
  }
}
