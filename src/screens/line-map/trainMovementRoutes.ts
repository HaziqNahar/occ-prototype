import { MAP_SECTION_OFFSETS } from './model'
import { isTimetableIneligibleGuideRailId } from './timetableRouteStateCleanup'

export type TrainRouteAnimationPoint = {
  x: number
  y: number
}

export type TrainRouteAnimationStep = {
  point: TrainRouteAnimationPoint
  segmentId: string
}

export const TRAIN_MARKER_UPPER_ROUTE_Y = 205
export const TRAIN_MARKER_LOWER_ROUTE_Y = 508
export const TRAIN_FLAT_RAIL_OCCUPANCY_TOLERANCE = 48
export const TRAIN_ROUTE_STEP_POSITION_TOLERANCE = 8

export const TRAIN_314_S610_TO_RT2_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  {
    segmentId: 'rail-705',
    point: { x: MAP_SECTION_OFFSETS.section04 + 105, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-703',
    point: { x: MAP_SECTION_OFFSETS.section04 + 49, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-701',
    point: { x: MAP_SECTION_OFFSETS.section04 + 17, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-621',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1265, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-619',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1242, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-617',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1198, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-P615',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1129, y: 283 },
  },
  {
    segmentId: 'rail-P610',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1111, y: 424 },
  },
  {
    segmentId: 'rail-614',
    point: { x: MAP_SECTION_OFFSETS.section03 + 999, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-P606',
    point: { x: MAP_SECTION_OFFSETS.section03 + 840, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-650',
    point: { x: MAP_SECTION_OFFSETS.section03 + 819, y: 243 },
  },
  {
    segmentId: 'rail-652',
    point: { x: MAP_SECTION_OFFSETS.section03 + 796, y: 110 },
  },
] as const

export const TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  {
    segmentId: 'rail-618',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1194, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-616',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1116, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-614',
    point: { x: MAP_SECTION_OFFSETS.section03 + 999, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-P606',
    point: { x: MAP_SECTION_OFFSETS.section03 + 840, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-650',
    point: { x: MAP_SECTION_OFFSETS.section03 + 819, y: 243 },
  },
  {
    segmentId: 'rail-652',
    point: { x: MAP_SECTION_OFFSETS.section03 + 796, y: 110 },
  },
] as const

export const SKG_TO_PGC_MAINLINE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  {
    segmentId: 'rail-617',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1198, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-619',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1242, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-621',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1265, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-701',
    point: { x: MAP_SECTION_OFFSETS.section04 + 17, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-703',
    point: { x: MAP_SECTION_OFFSETS.section04 + 49, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-705',
    point: { x: MAP_SECTION_OFFSETS.section04 + 105, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-707',
    point: { x: MAP_SECTION_OFFSETS.section04 + 236, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-709',
    point: { x: MAP_SECTION_OFFSETS.section04 + 294, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-711',
    point: { x: MAP_SECTION_OFFSETS.section04 + 338, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-713',
    point: { x: MAP_SECTION_OFFSETS.section04 + 370, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-715',
    point: { x: MAP_SECTION_OFFSETS.section04 + 411, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-1103',
    point: { x: MAP_SECTION_OFFSETS.section04 + 493, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-1105',
    point: { x: MAP_SECTION_OFFSETS.section04 + 589, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-1107',
    point: { x: MAP_SECTION_OFFSETS.section04 + 690, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-1109',
    point: { x: MAP_SECTION_OFFSETS.section04 + 791, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
] as const

export const PGC_TO_SKG_UPPER_MAINLINE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  ...SKG_TO_PGC_MAINLINE_ROUTE_STEPS,
].reverse()

export const PGC_TO_S608_HOLD_UPPER_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  ...PGC_TO_SKG_UPPER_MAINLINE_ROUTE_STEPS,
  {
    segmentId: 'rail-615',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1134, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-613',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1020, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-P613',
    point: { x: MAP_SECTION_OFFSETS.section03 + 979, y: 283 },
  },
  {
    segmentId: 'rail-P608',
    point: { x: MAP_SECTION_OFFSETS.section03 + 997, y: 398 },
  },
  {
    segmentId: 'rail-614',
    point: { x: MAP_SECTION_OFFSETS.section03 + 999, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-616',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1116, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-618',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1194, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
] as const

export const SKG_TO_PGL_MAINLINE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = (
  SKG_TO_PGC_MAINLINE_ROUTE_STEPS.slice(0, 8)
)

export const RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  {
    segmentId: 'rail-655',
    point: { x: MAP_SECTION_OFFSETS.section03 + 861, y: 127 },
  },
  {
    segmentId: 'rail-653',
    point: { x: MAP_SECTION_OFFSETS.section03 + 887, y: 274 },
  },
  {
    segmentId: 'rail-P609',
    point: { x: MAP_SECTION_OFFSETS.section03 + 910, y: 270 },
  },
  {
    segmentId: 'rail-P611',
    point: { x: MAP_SECTION_OFFSETS.section03 + 918, y: 260 },
  },
  {
    segmentId: 'rail-613',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1020, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-615',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1134, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-617',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1198, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
] as const

export const SKG_TO_PGL_TIMETABLE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  ...RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS,
  ...SKG_TO_PGL_MAINLINE_ROUTE_STEPS.slice(1),
]

export const SKG_TO_PGC_TIMETABLE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  ...RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS,
  ...SKG_TO_PGC_MAINLINE_ROUTE_STEPS.slice(1),
]

export const SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.length - 1

// Hougang (HGN) to Buangkok (BGK) to Sengkang (SKG) on the upper track (NB),
// up to the step before the SKG NB platform (rail-617), and the lower track (SB)
// from the step after the SKG SB platform (rail-618) down to the HGN SB platform.
// The timetable trains run from HGN (the stretch ends there; nothing beyond it
// towards HarbourFront is simulated).
export const HGN_TO_SKG_NB_APPROACH_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  {
    segmentId: 'rail-521',
    point: { x: MAP_SECTION_OFFSETS.section03 + 384, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-523',
    point: { x: MAP_SECTION_OFFSETS.section03 + 427, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-525',
    point: { x: MAP_SECTION_OFFSETS.section03 + 459, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-601',
    point: { x: MAP_SECTION_OFFSETS.section03 + 495, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-603',
    point: { x: MAP_SECTION_OFFSETS.section03 + 551, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-605A',
    point: { x: MAP_SECTION_OFFSETS.section03 + 638, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-605B',
    point: { x: MAP_SECTION_OFFSETS.section03 + 708, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-607',
    point: { x: MAP_SECTION_OFFSETS.section03 + 760, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-609',
    point: { x: MAP_SECTION_OFFSETS.section03 + 791, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-611',
    point: { x: MAP_SECTION_OFFSETS.section03 + 898, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-613',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1020, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-615',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1134, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
] as const

export const SKG_TO_HGN_SB_DEPARTURE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  {
    segmentId: 'rail-616',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1102, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-614',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1016, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-612',
    point: { x: MAP_SECTION_OFFSETS.section03 + 915, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-610',
    point: { x: MAP_SECTION_OFFSETS.section03 + 799, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-608',
    point: { x: MAP_SECTION_OFFSETS.section03 + 760, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-606',
    point: { x: MAP_SECTION_OFFSETS.section03 + 680, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-604',
    point: { x: MAP_SECTION_OFFSETS.section03 + 602, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-602',
    point: { x: MAP_SECTION_OFFSETS.section03 + 555, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-600',
    point: { x: MAP_SECTION_OFFSETS.section03 + 523, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-524',
    point: { x: MAP_SECTION_OFFSETS.section03 + 491, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-522',
    point: { x: MAP_SECTION_OFFSETS.section03 + 459, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-520',
    point: { x: MAP_SECTION_OFFSETS.section03 + 427, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-518',
    point: { x: MAP_SECTION_OFFSETS.section03 + 384, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
] as const

// Step index of the BGK platform on each stretch (rail-607 NB, rail-608 SB).
export const HGN_TO_SKG_NB_BGK_PLATFORM_STEP_INDEX = HGN_TO_SKG_NB_APPROACH_ROUTE_STEPS.findIndex((step) => step.segmentId === 'rail-607')
export const SKG_TO_HGN_SB_BGK_PLATFORM_STEP_OFFSET = SKG_TO_HGN_SB_DEPARTURE_ROUTE_STEPS.findIndex((step) => step.segmentId === 'rail-608')

export const HGN_TO_PGL_MAINLINE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  ...HGN_TO_SKG_NB_APPROACH_ROUTE_STEPS,
  ...SKG_TO_PGL_MAINLINE_ROUTE_STEPS,
]

export const HGN_TO_PGC_MAINLINE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  ...HGN_TO_SKG_NB_APPROACH_ROUTE_STEPS,
  ...SKG_TO_PGC_MAINLINE_ROUTE_STEPS,
]

export const PGC_TO_SKG_MAINLINE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  {
    segmentId: 'rail-1108',
    point: { x: MAP_SECTION_OFFSETS.section04 + 791, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-1106',
    point: { x: MAP_SECTION_OFFSETS.section04 + 703, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-1104',
    point: { x: MAP_SECTION_OFFSETS.section04 + 587, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-1102',
    point: { x: MAP_SECTION_OFFSETS.section04 + 492, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-716',
    point: { x: MAP_SECTION_OFFSETS.section04 + 410, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-714',
    point: { x: MAP_SECTION_OFFSETS.section04 + 369, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-712',
    point: { x: MAP_SECTION_OFFSETS.section04 + 337, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-710',
    point: { x: MAP_SECTION_OFFSETS.section04 + 292, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-708',
    point: { x: MAP_SECTION_OFFSETS.section04 + 248, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-706',
    point: { x: MAP_SECTION_OFFSETS.section04 + 199, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-704',
    point: { x: MAP_SECTION_OFFSETS.section04 + 132, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-702',
    point: { x: MAP_SECTION_OFFSETS.section04 + 61, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-700',
    point: { x: MAP_SECTION_OFFSETS.section04 + 12, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-622',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1265, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-620',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1230, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-618',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1194, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
] as const

export const PGL_TO_SKG_MAINLINE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = (
  PGC_TO_SKG_MAINLINE_ROUTE_STEPS.slice(7)
)

export const PGC_TO_HGN_MAINLINE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  ...PGC_TO_SKG_MAINLINE_ROUTE_STEPS,
  ...SKG_TO_HGN_SB_DEPARTURE_ROUTE_STEPS,
]

export const PGL_TO_HGN_MAINLINE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  ...PGL_TO_SKG_MAINLINE_ROUTE_STEPS,
  ...SKG_TO_HGN_SB_DEPARTURE_ROUTE_STEPS,
]

export const S1104_TO_S608_HOLD_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  {
    segmentId: 'rail-1109',
    point: { x: MAP_SECTION_OFFSETS.section04 + 791, y: TRAIN_MARKER_UPPER_ROUTE_Y },
  },
  {
    segmentId: 'rail-P1103',
    point: { x: MAP_SECTION_OFFSETS.section04 + 650, y: 285 },
  },
  {
    segmentId: 'rail-1115',
    point: { x: MAP_SECTION_OFFSETS.section04 + 633, y: 360 },
  },
  {
    segmentId: 'rail-P1100',
    point: { x: MAP_SECTION_OFFSETS.section04 + 575, y: 432 },
  },
  {
    segmentId: 'rail-1102',
    point: { x: MAP_SECTION_OFFSETS.section04 + 492, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-716',
    point: { x: MAP_SECTION_OFFSETS.section04 + 410, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-714',
    point: { x: MAP_SECTION_OFFSETS.section04 + 369, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-712',
    point: { x: MAP_SECTION_OFFSETS.section04 + 337, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-710',
    point: { x: MAP_SECTION_OFFSETS.section04 + 292, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-708',
    point: { x: MAP_SECTION_OFFSETS.section04 + 248, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-706',
    point: { x: MAP_SECTION_OFFSETS.section04 + 199, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-704',
    point: { x: MAP_SECTION_OFFSETS.section04 + 132, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-702',
    point: { x: MAP_SECTION_OFFSETS.section04 + 61, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-700',
    point: { x: MAP_SECTION_OFFSETS.section04 + 12, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-622',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1265, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-620',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1230, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-618',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1194, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
] as const

export const S702_TO_S608_HOLD_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  {
    segmentId: 'rail-P703',
    point: { x: MAP_SECTION_OFFSETS.section04 + 227, y: 282 },
  },
  {
    segmentId: 'rail-P702',
    point: { x: MAP_SECTION_OFFSETS.section04 + 209, y: 398 },
  },
  {
    segmentId: 'rail-704',
    point: { x: MAP_SECTION_OFFSETS.section04 + 132, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-702',
    point: { x: MAP_SECTION_OFFSETS.section04 + 61, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-700',
    point: { x: MAP_SECTION_OFFSETS.section04 + 12, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-622',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1265, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-620',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1230, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
  {
    segmentId: 'rail-618',
    point: { x: MAP_SECTION_OFFSETS.section03 + 1194, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
] as const

export const PGC_TO_RT2_DEPOT_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = [
  ...S1104_TO_S608_HOLD_ROUTE_STEPS,
  ...TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS.slice(1),
]

export const PGC_TO_RT2_DEPOT_TIMETABLE_ROUTE_STEPS: readonly TrainRouteAnimationStep[] = PGC_TO_RT2_DEPOT_ROUTE_STEPS
  .filter((step) => !isTimetableIneligibleGuideRailId(step.segmentId))

// PGC platforms (B2). The timetable names each PGC trip's platform: PGCN is
// the upper platform (1109), PGCS the lower (1108). Line 04 (SKG to PGC) and
// the route list: a northbound train for PGCS turns off at 1103 over P1101,
// 1115 and P1102 into 1108 (R1101_1109); a southbound train from PGCN leaves
// 1109 over P1103, 1115 and P1100 for 1102 (R1104_704).
const PGCS_ARRIVAL_STEPS: readonly TrainRouteAnimationStep[] = [
  {
    segmentId: 'rail-P1101',
    point: { x: MAP_SECTION_OFFSETS.section04 + 624, y: 268 },
  },
  {
    segmentId: 'rail-1115',
    point: { x: MAP_SECTION_OFFSETS.section04 + 633, y: 360 },
  },
  {
    segmentId: 'rail-P1102',
    point: { x: MAP_SECTION_OFFSETS.section04 + 668, y: 432 },
  },
  {
    segmentId: 'rail-1108',
    point: { x: MAP_SECTION_OFFSETS.section04 + 791, y: TRAIN_MARKER_LOWER_ROUTE_Y },
  },
]

export const TRAIN_ROUTE_RENDER_STEPS: readonly TrainRouteAnimationStep[] = [
  ...RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS,
  ...SKG_TO_PGC_MAINLINE_ROUTE_STEPS,
  ...PGC_TO_SKG_MAINLINE_ROUTE_STEPS,
  ...PGC_TO_S608_HOLD_UPPER_ROUTE_STEPS,
  ...S1104_TO_S608_HOLD_ROUTE_STEPS,
  ...S702_TO_S608_HOLD_ROUTE_STEPS,
  ...TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS,
  ...TRAIN_314_S610_TO_RT2_ROUTE_STEPS,
  ...HGN_TO_SKG_NB_APPROACH_ROUTE_STEPS,
  ...SKG_TO_HGN_SB_DEPARTURE_ROUTE_STEPS,
  ...PGCS_ARRIVAL_STEPS,
]

// A northbound path that ends at PGCN, ended at PGCS instead.
export function toPgcsArrivalSteps(steps: readonly TrainRouteAnimationStep[]): readonly TrainRouteAnimationStep[] {
  const turnOff = steps.findIndex((step) => step.segmentId === 'rail-1103')

  if (turnOff < 0 || steps.at(-1)?.segmentId !== 'rail-1109') {
    throw new Error('toPgcsArrivalSteps: the path must run 1103 ... 1109')
  }

  return [...steps.slice(0, turnOff + 1), ...PGCS_ARRIVAL_STEPS]
}

// A southbound path that starts at PGCS, started at PGCN instead.
export function toPgcnDepartureSteps(steps: readonly TrainRouteAnimationStep[]): readonly TrainRouteAnimationStep[] {
  const join = steps.findIndex((step) => step.segmentId === 'rail-716')

  if (join < 0 || steps[0]?.segmentId !== 'rail-1108') {
    throw new Error('toPgcnDepartureSteps: the path must run 1108 ... 716')
  }

  return [...S1104_TO_S608_HOLD_ROUTE_STEPS.slice(0, S1104_TO_S608_HOLD_ROUTE_STEPS.findIndex((step) => step.segmentId === 'rail-716')), ...steps.slice(join)]
}

export const HGN_TO_PGCS_MAINLINE_ROUTE_STEPS = toPgcsArrivalSteps(HGN_TO_PGC_MAINLINE_ROUTE_STEPS)
export const SKG_TO_PGCS_TIMETABLE_ROUTE_STEPS = toPgcsArrivalSteps(SKG_TO_PGC_TIMETABLE_ROUTE_STEPS)
export const PGCN_TO_SKG_MAINLINE_ROUTE_STEPS = toPgcnDepartureSteps(PGC_TO_SKG_MAINLINE_ROUTE_STEPS)
export const PGCN_TO_HGN_MAINLINE_ROUTE_STEPS = toPgcnDepartureSteps(PGC_TO_HGN_MAINLINE_ROUTE_STEPS)

// A step's index on a path, by its block.
export function getRouteStepIndex(steps: readonly TrainRouteAnimationStep[], segmentId: string) {
  const index = steps.findIndex((step) => step.segmentId === segmentId)

  if (index < 0) {
    throw new Error(`getRouteStepIndex: ${segmentId} is not on the path`)
  }

  return index
}
