export const API_ENDPOINTS = {
  login:
    'https://loja.gwmmotors.com.br/brazil-official-commerce/brazil-official-gateway/pc-api/api/v1.0/userAuth/loginAccount',
  vehicle: 'https://br-app-gateway.gwmcloud.com/app-api/api/v1.0',
} as const

export const LOGIN_HEADERS = {
  appId: '6',
  brand: '6',
  brandId: 'CCZ001',
  country: 'BR',
  deviceType: '0',
  enterpriseId: 'CC01',
  gwId: '',
  'If-Modified-Since': '0',
  language: 'pt_BR',
  rs: '5',
  terminal: 'GW_PC_GWM',
} as const

export const VEHICLE_HEADERS = {
  brand: '6',
  country: 'BR',
  language: 'pt_BR',
  regioncode: 'BR',
  rs: '2',
  systemtype: '2',
  terminal: 'GW_APP_GWM',
} as const

export const SERVICE_CODES = {
  engine: '0x03',
  ac: '0x04',
  doors: '0x05',
  windows: '0x08',
  trunk: '0x09',
  charging: '0x01',
} as const

export const SENSOR_CODES = {
  doorLock: 2208001,
  trunkState: 2206001,
  batterySOC: 2013021,
  chargingStatus: 2041142,
  acStatus: 2202001,
  windowFrontLeft: 2210001,
  windowFrontRight: 2210002,
  windowRearLeft: 2210003,
  windowRearRight: 2210004,
  sunroof: 2210005,
  evRange: 2011501,
  gasRange: 2011007,
  fuelLevel: 2017002,
  auxiliaryBattery: 2013005,
  odometer: 2103010,
  chargerConnected: 2042082,
  tirePressureFrontLeft: 2101001,
  tirePressureFrontRight: 2101002,
  tirePressureRearLeft: 2101003,
  tirePressureRearRight: 2101004,
  tireTempFrontLeft: 2101005,
  tireTempFrontRight: 2101006,
  tireTempRearLeft: 2101007,
  tireTempRearRight: 2101008,
} as const

export const COMMAND_TIMEOUT_MS = 60000
