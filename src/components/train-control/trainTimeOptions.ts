import type { TrainDirection, TrainState } from '../../types'

export const ARRIVAL_TIME_STATION_OPTIONS = [
  'HBF',
  'OTP',
  'CNT',
  'CQY',
  'DBG',
  'LTI',
  'FRP',
  'BNK',
  'PTP',
  'WLH',
  'SER',
  'KVN',
  'HGN',
  'BGK',
  'SKG',
  'PGL',
  'PGC',
  'NED',
] as const

export const ARRIVAL_TIME_STATION_MENU_OPTIONS = ARRIVAL_TIME_STATION_OPTIONS
export const ARRIVAL_TIME_STATION_VISIBLE_ROWS = 8
export const ARRIVAL_TIME_STATION_SCROLL_TRACK_HEIGHT = 132
export const PLATFORM_SIDING_VISIBLE_ROWS = 6
export const PLATFORM_SIDING_SCROLL_TRACK_HEIGHT = 90

export const PLATFORM_SIDING_OPTIONS_BY_STATION: Record<string, readonly string[]> = {
  HBF: ['HBFS', 'HBFN', 'HBFC', 'HBF1'],
  OTP: ['T202', 'OTPS', 'OTPN'],
  CNT: ['CNTS', 'CNTN'],
  CQY: ['CQYS', 'CQYN'],
  DBG: ['DBGS', 'DBGN'],
  LTI: ['LTIS', 'LTIN', 'LTIC'],
  FRP: ['FRPS', 'FRPN'],
  BNK: ['BNKS', 'BNKN'],
  PTP: ['PTPS', 'PTPN', 'PTPC'],
  WLH: ['WLHS', 'WLHN'],
  SER: ['SERS', 'SERN'],
  KVN: ['KVNS', 'KVNN'],
  HGN: ['HGNS', 'HGNN'],
  BGK: ['RT3L', 'BGKS', 'BGKN'],
  SKG: ['SKGS', 'SKGN', 'RT2L', 'RT1L'],
  PGL: ['PGLS', 'PGLN'],
  PGC: ['PGCS', 'PGCN', 'PGC2', 'PGC1'],
  NED: [
    'W4',
    'W3',
    'W2',
    'W1',
    'UC',
    'TTW',
    'TTE',
    'TT1N',
    'TT1',
    'B20',
    'S9W',
    'S9E',
    'S8W',
    'S8E',
    'S7W',
    'S7E',
    'S6W',
    'S6E',
    'S5W',
    'S5E',
    'S4W',
    'S4E',
    'S3W',
    'S3E',
    'S2W',
    'S2E',
    'S1W',
    'S1E',
    'S12W',
    'S12E',
    'S10W',
    'S10E',
    'RT3D',
    'RT2D',
    'RT1D',
    'H5',
    'H3',
    'H2',
    'H1',
    'E8',
    'E7',
    'E6',
    'E5',
    'E4',
    'E3',
    'E2',
    'E1',
    'DW',
    'B3',
    'B2',
    'B1',
  ],
}

export type TrainTimeSelection = {
  command: string
  kind: 'arrival' | 'departure'
  platformSiding: string
  station: string
}

function normalizeTrainTimeOption(value: string | undefined) {
  return (value ?? '').trim().toUpperCase()
}

export function getPlatformSidingMenuOptions(station: string, direction: 'NB' | 'SB'): readonly string[] {
  if (!station) {
    return [] as const
  }

  return getChangeEndsPlatformSidingMenuOptions(station, direction)
}

export function getTrainServiceDirectionLabel(train: Pick<TrainState, 'direction' | 'service'>): 'NB' | 'SB' {
  if (train.service === 'NB' || train.service === 'SB') {
    return train.service
  }

  return train.direction === 'left' ? 'SB' : 'NB'
}

export function getChangeEndsPlatformSidingMenuOptions(station: string, direction: 'NB' | 'SB'): readonly string[] {
  if (!station) {
    return [] as const
  }

  const capturedOptions = PLATFORM_SIDING_OPTIONS_BY_STATION[station]

  if (capturedOptions) {
    return capturedOptions
  }

  const preferred = `${station}${direction === 'NB' ? 'N' : 'S'}`
  const alternate = `${station}${direction === 'NB' ? 'S' : 'N'}`

  return [preferred, alternate] as const
}

export function isRt2DepotArrivalDestination(selection: TrainTimeSelection | undefined) {
  return selection?.kind === 'arrival'
    && normalizeTrainTimeOption(selection.station) === 'NED'
    && normalizeTrainTimeOption(selection.platformSiding) === 'RT2D'
}

export function isSkgArrivalDestination(selection: TrainTimeSelection | undefined) {
  const platformSiding = normalizeTrainTimeOption(selection?.platformSiding)

  return selection?.kind === 'arrival'
    && normalizeTrainTimeOption(selection.station) === 'SKG'
    && (platformSiding === 'SKGS' || platformSiding === 'SKGN')
}

export function isManualMovementArrivalDestination(selection: TrainTimeSelection | undefined) {
  return isRt2DepotArrivalDestination(selection) || isSkgArrivalDestination(selection)
}

export function hasTrainMovementDestination(selection: TrainTimeSelection | undefined) {
  return selection?.kind === 'arrival'
    && selection.station.trim().length > 0
    && selection.platformSiding.trim().length > 0
}

export function getTrainMarkerDirectionForTimeSelection(
  selection: TrainTimeSelection | undefined,
  fallbackDirection: TrainDirection,
): TrainDirection {
  const station = normalizeTrainTimeOption(selection?.station)
  const platformSiding = normalizeTrainTimeOption(selection?.platformSiding)

  if (station === 'NED' && platformSiding === 'RT2D') {
    return 'left'
  }

  if (station === 'SKG' && platformSiding === 'SKGS') {
    return 'left'
  }

  if (station === 'SKG' && platformSiding === 'SKGN') {
    return 'right'
  }

  return fallbackDirection
}

// An arrival needs a station and platform. A departure runs to the Arrival
// Time set before, or to the station and platform chosen with it; one with
// neither is not sent, and its dialog stays open and says why (OCC-04).
export const TRAIN_TIME_AREA_REQUIRED_REASON = 'Choose a station and platform first.'
export const DEPARTURE_DESTINATION_REQUIRED_REASON = 'Set the Arrival Time first, or choose a station and platform.'
