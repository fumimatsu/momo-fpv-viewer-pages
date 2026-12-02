(async () => {
  'use strict';
  // These modes belong to the local Relay build, including when this artifact is previewed locally.
  const localOnlyParameter = ['experience', 'dummyPlug', 'tutorial', 'tutorialEntry',
    'standbyReturn', 'simulatorControl', 'coursePosition']
    .find(key => new URLSearchParams(location.search).has(key)
      || new URLSearchParams(location.hash.slice(1)).has(key));
  if (localOnlyParameter) {
    document.body.textContent = 'この機能はローカル版Pilot専用です。通常の操縦URLで開き直してください。';
    throw new Error('Local-only Pilot option is not available on Pages: ' + localOnlyParameter);
  }


  const PILOT_BUILD_ID = '20261106-map-continuous-speed';
  // Match the compact CSS viewport, including phones rotated to landscape.
  const compactPilotViewport = window.matchMedia('(max-width: 720px), (max-width: 1024px) and (max-height: 600px)');
  const EXPERIENCE_DEMO = false;
  let experienceSession = null;
  const drivingModes = window.MomoDrivingModes;
  if (!drivingModes?.parsePolicy || !drivingModes?.gearAction) throw new Error('MomoDrivingModes is required.');
  const raceUiPerformance = window.MomoRaceUiPerformance;
  if (!raceUiPerformance?.createRaceFixture || !raceUiPerformance?.createSvgPathLookup
      || !raceUiPerformance?.pointAtProgress || !raceUiPerformance?.createDurationSampler
      || !raceUiPerformance?.RouteMotionTracker || !raceUiPerformance?.mapAnchorFromStanding
      || !raceUiPerformance?.mapRpmSample) {
    throw new Error('MomoRaceUiPerformance is required.');
  }
  const requestedCourseLayout = getStringParam(['courseLayout'], 'experience-v1');
  const courseLayout = await window.MomoCourseLayout?.load(requestedCourseLayout).catch(error => {
    document.getElementById('raceBattleState').textContent = 'MAP CONFIG ERROR';
    console.error(error);
    return null;
  });
  if (courseLayout && (!courseLayout.applyToSvg || courseLayout.id !== requestedCourseLayout
      || !Array.isArray(courseLayout.sectorBoundaries))) {
    throw new Error('Configured MomoCourseLayout is required.');
  }
  const notificationModule = window.MomoNotificationController;
  if (!notificationModule?.createNotificationController || !notificationModule?.PRIORITIES) {
    throw new Error('MomoNotificationController is required.');
  }
  const NOTIFICATION_PRIORITIES = notificationModule.PRIORITIES;
  const imuDriveModule = window.MomoImuDriveCalibration;
  if (!imuDriveModule?.createController || !imuDriveModule?.STATES) {
    throw new Error('MomoImuDriveCalibration is required.');
  }
  const browserKokoro = window.MomoBrowserKokoro;
  const pilotCalloutModule = window.MomoPilotCalloutPlanner;
  if (!pilotCalloutModule?.createPlanner) {
    throw new Error('MomoPilotCalloutPlanner is required.');
  }
  const raceAnnouncer = window.MomoRaceAnnouncer;
  if (!raceAnnouncer?.buildLapAnnouncement || !raceAnnouncer?.buildRaceSummary ||
      !raceAnnouncer?.buildSafetyAnnouncement || !raceAnnouncer?.buildQualifyingAnnouncement ||
      !raceAnnouncer?.selectPreferredVoice ||
			!raceAnnouncer?.playSignal || !raceAnnouncer?.normalizeRemoteLanguage ||
			!raceAnnouncer?.buildRemotePreference || !raceAnnouncer?.buildRemoteCalloutRequest ||
      !raceAnnouncer?.parseRemoteMessage ||
			!raceAnnouncer?.createRemoteAudioTracker) {
    throw new Error('MomoRaceAnnouncer is required.');
  }
  const NOTIFICATION_GROUPS = Object.freeze({
    ATTENTION: 'race-attention',
    RESULT: 'race-result',
    LAP: 'race-lap',
    PIT: 'race-pit',
    DAMAGE: 'vehicle-damage',
    BOOST: 'vehicle-boost',
    SAFETY: 'race-safety',
    DIRECTION: 'vehicle-direction',
  });
  const DEFAULT_HOST = '192.168.11.3:8080';
  const RECONNECT_BASE_DELAY_MS = 500;
  const RECONNECT_MAX_DELAY_MS = 5000;
  const ROOM_FULL_RETRY_BASE_DELAY_MS = getNumberParam('roomFullRetryMs', 10000);
  const ROOM_FULL_RETRY_MAX_DELAY_MS = getNumberParam('roomFullRetryMaxMs', 30000);
  const VIDEO_FREEZE_TIMEOUT_MS = getNumberParam('videoFreezeMs', 12000);
  const CONNECT_GRACE_MS = getNumberParam('connectGraceMs', 15000);
  const SIGNALING_MODE = getStringParam(['signaling', 'signalingMode'], 'relay').toLowerCase();
  // signaling=ayame でも Relay が相手なら、Pi 直結用 serial ではなく Relay の
  // command / telemetry / race 契約を使う。外部 Pilot URL は relayTransport=1 を指定する。
  const RELAY_TRANSPORT = SIGNALING_MODE === 'relay' || getBooleanParam('relayTransport', false);
  const GARAGE_AVAILABLE = SIGNALING_MODE === 'relay';
  const AUTO_RECONNECT = getBooleanParam('autoReconnect', true);
  const AUTO_RECONNECT_ON_VIDEO_LOST = getBooleanParam('videoReconnect', SIGNALING_MODE === 'ayame');
  const AUTO_HIDE_CURSOR = getBooleanParam('hideCursor', true);
  const CURSOR_IDLE_MS = Math.max(500, Math.min(10000, getNumberParam('cursorIdleMs', 2000)));
  const RACE_CAR_ID = getStringParam(['carId', 'raceCarId'], '');
  const CONTROL_UI_MODE = normalizeControlUiMode(getStringParam(['controlUi'], EXPERIENCE_DEMO ? 'drive' : 'auto'));
  const RC_TX_INTERVAL_MS = getNumberParam('rcTxMs', 20);
  const RC_STEERING_THROW = getNumberParam('rcSteeringThrow', 500);
  const RC_THROTTLE_THROW = getNumberParam('rcThrottleThrow', 300);
  const RC_THROTTLE_MIN = getNumberParam('rcThrottleMin', 1300);
  const RC_BRAKE_VALUE = getNumberParam('rcBrakeValue', 1300);
  const RC_BRAKE_DURATION_MS = getNumberParam('rcBrakeMs', 1000);
  const RC_BRAKE_THRESHOLD = getNumberParam('rcBrakeThreshold', 1700);
	const RC_THROTTLE_GEAR_MIN_VALUES = [1300, 1300, 1200, 1100, 1000];
	const RC_THROTTLE_GEAR_MAX_VALUES = [1620, 1700, 1800, 1900, 2000];
	const RC_GEAR_COUNT = 3;
  const RC_INITIAL_GEAR = Math.max(1, Math.min(RC_GEAR_COUNT, getIntegerParam('rcGear', 1)));
  const RC_STEERING_NEUTRAL_DEADBAND_US = getNumberParamAllowZero('rcSteeringNeutralDeadband', 10);
  const RC_THROTTLE_NEUTRAL_DEADBAND_US = getNumberParamAllowZero('rcThrottleNeutralDeadband', 10);
  const GAMEPAD_PROFILE_STORAGE_KEY_LEGACY = 'fpvGamepadMapping';
  const M5_AUDIO_ENABLED_STORAGE_KEY = 'momoM5AudioEnabled';
  const GAMEPAD_PROFILE_STORAGE_KEY = getGamepadProfileStorageKey();
  const GAMEPAD_PROFILE = loadGamepadProfile();
  const DUMMY_TRANSPORT = null;
  const LOCAL_DUMMY_PLUG = false;
  const LOCAL_GRID_RETURN_INPUT = false;
  const OPERATION_TUTORIAL = false;
  const STANDBY_RETURN = false;
  const GAMEPAD_ENABLED = getBooleanParam('gamepad', true) && (!LOCAL_DUMMY_PLUG || LOCAL_GRID_RETURN_INPUT) && !EXPERIENCE_DEMO;
  const GAMEPAD_DRIVE_BUTTON_ENABLED = getBooleanParam('gamepadDriveButtonEnabled', true);
  let gamepadInput = readGamepadInputSettings();
  const OSD_UPDATE_INTERVAL_MS = getNumberParam('osdMs', 100);
  const DRIVE_HUD_RENDER_INTERVAL_MS = 1000 / 30;
  const DC_PING_ENABLED = getBooleanParam('dcPing', false);
  const DC_PING_INTERVAL_MS = getNumberParam('dcPingMs', 1000);
  // ffbTest は過去の検証 URL 向けの互換名。通常は gamepad.html の ffbEnabled を使う。
  const FFB_ENABLED = getBooleanParamWithProfile('ffbEnabled', 'ffbEnabled', getBooleanParam('ffbTest', true)) && !LOCAL_GRID_RETURN_INPUT && !EXPERIENCE_DEMO;
  const FFB_BRIDGE_URL = getStringParam('ffbUrl', GAMEPAD_PROFILE?.ffbBridgeUrl || 'ws://127.0.0.1:24725');
  const inputSetRuntime = window.MomoInputSetRuntime.create(EXPERIENCE_DEMO
    ? { pc: false, storage: { getItem: key => key === 'momoInputSetMode' ? 'v1' : null } }
    : { url: FFB_BRIDGE_URL, required: getNumberParam('inputSetVersion', 0) === 2 });
  let inputSetSetup = null;
  const inputProfileApi = window.MomoInputProfileBridge;
  const pcInputClient = inputProfileApi.createClient(FFB_BRIDGE_URL);
  let inputProfileCheckGeneration = -1;
  let inputProfilePads = [];
  let inputProfileSelectedKey = '';
  const inputProfileExplicitIndex = getUrlParams().has('gamepadIndex');
  let inputProfileBlockedReason = '';
  let inputProfileSaveBusy = false;
  const FFB_BASE_FRICTION = Math.max(0, Math.min(1.0, getNumberParamWithProfile('ffbBaseFriction', 'ffbBaseFriction', 0.28)));
  const FFB_PARKING_FRICTION = Math.max(0, Math.min(1.0, getNumberParamWithProfile('ffbParkingFriction', 'ffbParkingFriction', 0.08)));
  const FFB_BASE_DAMPER = Math.max(0, Math.min(1.0, getNumberParamWithProfile('ffbBaseDamper', 'ffbBaseDamper', 0.05)));
  const FFB_SPEED_DAMPER = Math.max(0, Math.min(1.0, getNumberParamWithProfile('ffbSpeedDamper', 'ffbSpeedDamper', 0.15)));
  const FFB_PRESETS = Object.freeze({
    weak: Object.freeze({ label: 'Weak' }),
    medium: Object.freeze({ label: 'Medium' }),
    strong: Object.freeze({ label: 'Strong' }),
  });
  const CALIBRATION_STEPS = Object.freeze([
    Object.freeze({ id: 'steeringCenter', title: 'STEERING / CENTER', instruction: 'ハンドルまたはスティックを中央へ戻し、現在値を記録します。', visual: 'steering-center', visualHint: 'RETURN TO CENTER' }),
    Object.freeze({ id: 'steeringLeft', title: 'STEERING / FULL LEFT', instruction: 'ハンドルを左端まで回し、その位置を保ったまま現在値を記録します。', visual: 'steering-left', visualHint: 'TURN LEFT & HOLD' }),
    Object.freeze({ id: 'steeringRight', title: 'STEERING / FULL RIGHT', instruction: 'ハンドルを右端まで回し、その位置を保ったまま現在値を記録します。', visual: 'steering-right', visualHint: 'TURN RIGHT & HOLD' }),
    Object.freeze({ id: 'throttleIdle', title: 'THROTTLE / RELEASED', instruction: 'アクセルを踏まず、完全に戻した状態を記録します。', visual: 'pedal-throttle-release', visualHint: 'RELEASE ACCEL' }),
    Object.freeze({ id: 'throttlePressed', title: 'THROTTLE / FULL', instruction: 'アクセルを奥まで踏み込み、その位置を保ったまま現在値を記録します。', visual: 'pedal-throttle-press', visualHint: 'PRESS ACCEL' }),
    Object.freeze({ id: 'brakeIdle', title: 'BRAKE / RELEASED', instruction: 'ブレーキを踏まず、完全に戻した状態を記録します。', visual: 'pedal-brake-release', visualHint: 'RELEASE BRAKE' }),
    Object.freeze({ id: 'brakePressed', title: 'BRAKE / FULL', instruction: 'ブレーキを奥まで踏み込み、その位置を保ったまま現在値を記録します。', visual: 'pedal-brake-press', visualHint: 'PRESS BRAKE' }),
    Object.freeze({ id: 'paddleLeft', title: 'LEFT PADDLE', instruction: '左パドルを一度押します。入力を検出すると自動的に次へ進みます。なくても走行できます。', button: true, optional: true, visual: 'paddle-left', visualHint: 'PRESS OR SKIP' }),
    Object.freeze({ id: 'paddleRight', title: 'RIGHT PADDLE', instruction: '右パドルを一度押します。入力を検出すると自動的に次へ進みます。なくても走行できます。', button: true, optional: true, visual: 'paddle-right', visualHint: 'PRESS OR SKIP' }),
    Object.freeze({ id: 'driveButton', title: 'DRIVE BUTTON', instruction: '運転開始に使うボタンを一度押します。画面のDRIVEボタンを使う場合はスキップできます。', button: true, optional: true, visual: 'button', visualKey: 'DRIVE', visualHint: 'PRESS OR SKIP' }),
    Object.freeze({ id: 'ffbPresetButton', title: 'FFB BUTTON', instruction: 'FFB強度の切り替えに使うボタンを一度押します。画面で切り替える場合はスキップできます。', button: true, optional: true, visual: 'button', visualKey: 'FFB', visualHint: 'PRESS OR SKIP' }),
    Object.freeze({ id: 'menuButton', title: 'MENU BUTTON', instruction: '走行画面でMENUを開くボタンを一度押します。画面またはMキーを使う場合はスキップできます。', button: true, optional: true, visual: 'button', visualKey: 'MENU', visualHint: 'PRESS OR SKIP' }),
  ]);
  const FFB_INITIAL_PRESET = normalizeFfbPreset(getStringParam('ffbPreset', GAMEPAD_PROFILE?.ffbPreset || 'medium'));
  const FFB_SEND_INTERVAL_MS = Math.max(20, Math.min(100, getNumberParam('ffbSendMs', 20)));
  const FFB_RECONNECT_DELAY_MS = 2000;
  const FFB_DIRECTION_SIGN = getNumberParam('ffbDirectionSign', 1) < 0 ? -1 : 1;
  const FFB_CORNER_DIRECTION_SIGN = getNumberParam('ffbCornerDirectionSign', 1) < 0 ? -1 : 1;
  const AYAME_SIGNALING_URL = getStringParam(
    ['ayameUrl', 'signalingUrl'],
    'wss://ayame-labo.shiguredo.app/signaling',
  );
  const AYAME_ROOM_ID = getStringParam(['roomId', 'ayameRoomId'], '');
  const AYAME_CLIENT_ID = getAyameClientId();
  const AYAME_SIGNALING_KEY = getStringParam(['signalingKey', 'ayameKey'], '');
  let pilotSessionTicket = getStringParam(['pilotTicket', 'sessionTicket'], '');
  const AUTO_START = getBooleanParam('autoStart', SIGNALING_MODE !== 'ayame') && DUMMY_TRANSPORT !== 'preview' && !EXPERIENCE_DEMO;
  // Local UI checks can exercise Drive state without connecting to a vehicle.
  const DRIVE_UI_TEST_MODE = !AUTO_START && (EXPERIENCE_DEMO || getBooleanParam('driveUiTest', false));
  const DRIVE_UI_TEST_ESC = DRIVE_UI_TEST_MODE && getBooleanParam('escUiTest', false);
  const DRIVE_UI_TEST_ESC_RPM = Math.max(0, getIntegerParam('escUiTestRpm', 18420));
  const DRIVE_UI_TEST_ESC_VOLTAGE = getNumberParam('escUiTestVoltage', 7.9);
  const DRIVE_UI_TEST_ESC_TEMPERATURE = getNumberParam('escUiTestControllerTemp', 31);
  const DRIVE_UI_TEST_MOTOR_TEMPERATURE = getNumberParam('escUiTestMotorTemp', 29);
  const DRIVE_UI_TEST_HEALTH = DRIVE_UI_TEST_MODE
    ? getNumberParam('healthUiTest', -1)
    : -1;
	const DRIVE_UI_TEST_STEERING = DRIVE_UI_TEST_MODE ? getSignedNumberParam('steeringUiTest', 0) : 0;
	const DRIVE_UI_TEST_THROTTLE = DRIVE_UI_TEST_MODE ? getNumberParam('throttleUiTest', 0) : 0;
	const DRIVE_UI_TEST_BRAKE = DRIVE_UI_TEST_MODE ? getNumberParam('brakeUiTest', 0) : 0;
	const DRIVE_UI_TEST_FUEL = DRIVE_UI_TEST_MODE ? getNumberParam('fuelUiTest', 64) : -1;
	const DRIVE_UI_TEST_BOOST = DRIVE_UI_TEST_MODE ? getNumberParam('boostUiTest', 100) : -1;
	const DRIVE_UI_TEST_BOOST_STATE = DRIVE_UI_TEST_MODE
		? getStringParam(['boostStateUiTest'], 'ready').toLowerCase()
		: 'charging';
	const DRIVE_UI_TEST_PIT = DRIVE_UI_TEST_MODE && getBooleanParam('pitUiTest', false);
	const VEHICLE_RESOURCE_RECOVERY_ANIMATION_MS = 1000;
  const ICE_MODE = normalizeIceMode(getStringParam(['iceMode', 'ice'], 'auto'));
  const STUN_URLS = getStringListParam(['stunUrls', 'stunUrl'], ['stun:stun.l.google.com:19302']);
  const TURN_URLS = getStringListParam(['turnUrls', 'turnUrl'], []);
  const TURN_USERNAME = getStringParam(['turnUsername', 'turnUser'], '');
  const TURN_CREDENTIAL = getStringParam(['turnCredential', 'turnPassword'], '');
  const AUDIO_FILTER_DEFAULT = getBooleanParam('audioFilter', false);
  const AUDIO_FILTER_Q = getNumberParam('audioFilterQ', 24);
  const AUDIO_FILTER_FREQS = getStringListParam(['audioFilterFreqs'], ['50', '100', '150'])
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0);
  const MEDIA_CONTROLS_VISIBLE = getBooleanParam(
    'audioControls',
    getBooleanParam('mediaControls', true),
  );
  const MIC_DEFAULT_VOLUME = Math.max(0, Math.min(200, getNumberParamAllowZero('micVolume', 100)));
  const MIC_METER_INTERVAL_MS = 100;
  const ROOM_LOCK_ENABLED = getBooleanParam('roomLock', SIGNALING_MODE === 'ayame');
  const ROOM_LOCK_URL = normalizeBaseUrl(getStringParam(['lockUrl', 'roomLockUrl'], defaultRoomLockUrl()));
  const ROOM_LOCK_TTL_SEC = getNumberParam('roomLockTtl', 30);
  const ROOM_LOCK_POLL_MS = getNumberParam('roomLockPollMs', 5000);
  const ROOM_LOCK_HEARTBEAT_MAX_FAILURES = Math.max(1, getIntegerParam('roomLockHeartbeatFailures', 3));
  const ROOM_LEASE_STORAGE_KEY = 'fpvAyameRoomLeaseV1';
  const RACE_START_SIGNAL_LIGHT_COUNT = 5;
  const RACE_START_SIGNAL_GREEN_MS = Math.max(0, getNumberParam('raceSignalMs', 1500));
  const RACE_BATTLE_ENABLED = getBooleanParam('raceBattle', true);
  const RACE_BATTLE_DEMO = getBooleanParam('raceBattleDemo', false);
  const RACE_BATTLE_MAX_GAP_MS = 5000;
  const RACE_BATTLE_GAP_STEP_MS = 100;
  const RACE_MAP_ENABLED = getBooleanParam('raceMap', RACE_BATTLE_ENABLED);
  const RACE_MAP_MAXIMUM_CARS = raceUiPerformance.DEFAULT_MAXIMUM_CARS;
  const RACE_MAP_FIXTURE_CARS = raceUiPerformance.normalizeFixtureCarCount(
    getIntegerParam('raceMapCars', 0),
  );
  const RACE_MAP_METRICS_ENABLED = getBooleanParam(
    'raceMapMetrics',
    RACE_MAP_FIXTURE_CARS > 0,
  );
  const RACE_MAP_DEFAULT_LAP_MS = Math.max(3000, getNumberParam('raceMapDefaultLapMs', 24000));
  const RACE_MAP_RENDER_INTERVAL_MS = 1000 / 20;
  const RACE_LAP_HISTORY_LIMIT = 20;
  const RACE_MAP_SECTOR_BOUNDARIES = courseLayout?.sectorBoundaries || [];
  const RACE_MAP_COLORS = Object.freeze(['green', 'yellow', 'cyan', 'red']);
  const RACE_REAR_ATTENTION_ENABLED = getBooleanParam('rearAttention', true);
  const RACE_REAR_ATTENTION_DEMO = getBooleanParam('rearAttentionDemo', false);
  const RACE_REAR_WARNING_GAP_MS = Math.max(0, getNumberParam('rearWarningGapMs', 2500));
  const RACE_REAR_CRITICAL_GAP_MS = Math.min(
    RACE_REAR_WARNING_GAP_MS,
    Math.max(0, getNumberParam('rearCriticalGapMs', 1000)),
  );
  const RACE_REAR_RELEASE_GAP_MS = Math.max(
    RACE_REAR_WARNING_GAP_MS,
    getNumberParam('rearReleaseGapMs', 3000),
  );
  const RACE_REAR_WARNING_CLOSING_MS = Math.max(0, getNumberParam('rearWarningClosingMs', 300));
  const RACE_REAR_CRITICAL_CLOSING_MS = Math.max(0, getNumberParam('rearCriticalClosingMs', 100));
  const RACE_BLUE_FLAG_ENABLED = getBooleanParam('blueFlag', true);
  const RACE_MILESTONE_LAP_MS = Math.max(1500, getNumberParam('raceMilestoneLapMs', 3000));
  const RACE_MILESTONE_GOAL_MS = Math.max(1000, getNumberParam('raceMilestoneGoalMs', 30_000));
  const RACE_SUMMARY_DELAY_MS = Math.max(0, getNumberParamAllowZero('raceSummaryDelayMs', 10_000));
  const RACE_SUMMARY_DISPLAY_MS = Math.max(1000, getNumberParam('raceSummaryDisplayMs', 30_000));
  const RACE_MILESTONE_DEMO = getStringParam(['raceMilestoneDemo'], '').trim().toLowerCase();
  const RACE_BLUE_FLAG_DEMO = getBooleanParam('blueFlagDemo', false);
  const RACE_BLUE_FLAG_WARNING_GAP_MS = Math.max(0, getNumberParam('blueFlagGapMs', 3000));
  const RACE_BLUE_FLAG_RELEASE_GAP_MS = Math.max(
    RACE_BLUE_FLAG_WARNING_GAP_MS,
    getNumberParam('blueFlagReleaseGapMs', 4000),
  );
  const G_METER_ENABLED = getBooleanParam('gMeter', true);
  const G_METER_FULL_SCALE_G = Math.max(0.5, Math.min(3.0, getNumberParam('gMeterScaleG', 1.5)));
  const G_METER_DOT_RADIUS_PX = 42;
  const VEHICLE_BATTERY_CELLS = Math.max(1, Math.min(8, getIntegerParam('batteryCells', 2)));
  const VEHICLE_VOLTAGE_WARNING_V = Math.max(
    0,
    getNumberParam('batteryWarningV', VEHICLE_BATTERY_CELLS * 3.65),
  );
  const VEHICLE_VOLTAGE_CRITICAL_V = Math.min(
    VEHICLE_VOLTAGE_WARNING_V,
    Math.max(0, getNumberParam('batteryCriticalV', VEHICLE_BATTERY_CELLS * 3.5)),
  );
  const VEHICLE_ESC_TEMP_WARNING_C = getNumberParam('escTempWarningC', 70);
  const VEHICLE_ESC_TEMP_CRITICAL_C = Math.max(
    VEHICLE_ESC_TEMP_WARNING_C,
    getNumberParam('escTempCriticalC', 85),
  );
  const VEHICLE_MOTOR_TEMP_WARNING_C = getNumberParam('motorTempWarningC', 80);
  const VEHICLE_MOTOR_TEMP_CRITICAL_C = Math.max(
    VEHICLE_MOTOR_TEMP_WARNING_C,
    getNumberParam('motorTempCriticalC', 100),
  );
  const VEHICLE_SPEED_PROFILES = Object.freeze({
    'yokomo-offroad-250mm-v1': Object.freeze({
      tireRolloutMm: 250,
      overallGearRatio: 5.733,
      rpmKind: 'mechanical_provisional',
      motorPolePairs: 1,
      ffbSpeedFullKph: 30,
      speedConfidence: 0.65,
      dashboardRpmReferenceGear: 3,
      dashboardRpmScaleFromThrottleLimit: true,
    }),
  });
  const DEFAULT_VEHICLE_SPEED_PROFILE_ID = 'yokomo-offroad-250mm-v1';
  const VEHICLE_SPEED_PROFILE_ID = getStringParam(
    ['vehicleProfile', 'speedProfile'],
    DEFAULT_VEHICLE_SPEED_PROFILE_ID,
  ).trim();
  const FFB_SPEED_MODE = getStringParam('ffbSpeedMode', 'esc_rpm');
  const VEHICLE_SPEED_DEFAULT_PROFILE = VEHICLE_SPEED_PROFILES[VEHICLE_SPEED_PROFILE_ID] || null;
  const VEHICLE_TIRE_ROLLOUT_MM = Math.max(
    0,
    getNumberParam('tireRolloutMm', VEHICLE_SPEED_DEFAULT_PROFILE?.tireRolloutMm || 0),
  );
  const VEHICLE_OVERALL_GEAR_RATIO = Math.max(
    0,
    getNumberParam('overallGearRatio', VEHICLE_SPEED_DEFAULT_PROFILE?.overallGearRatio || 0),
  );
  const VEHICLE_RPM_KIND = getStringParam(
    ['rpmKind'],
    VEHICLE_SPEED_DEFAULT_PROFILE?.rpmKind || 'mechanical_provisional',
  ).toLowerCase();
  const VEHICLE_MOTOR_POLE_PAIRS = Math.max(
    1,
    getIntegerParam('motorPolePairs', VEHICLE_SPEED_DEFAULT_PROFILE?.motorPolePairs || 1),
  );
  const VEHICLE_RPM_SCALE = Math.max(0.0001, getNumberParam('rpmScale', 1));
  const VEHICLE_RPM_TO_KPH = Math.max(0, getNumberParamAllowZero('rpmToKph', 0));
  const VEHICLE_SPEED_PROFILE_READY = VEHICLE_RPM_TO_KPH > 0
    || (VEHICLE_TIRE_ROLLOUT_MM > 0 && VEHICLE_OVERALL_GEAR_RATIO > 0);
  const VEHICLE_FFB_SPEED_FULL_KPH = Math.max(
    1,
    getNumberParam('ffbSpeedFullKph', VEHICLE_SPEED_DEFAULT_PROFILE?.ffbSpeedFullKph || 30),
  );
  const VEHICLE_DASHBOARD_RPM_FULL = Math.max(
    0,
    getNumberParamAllowZero('dashboardRpmFull', VEHICLE_RPM_TO_KPH > 0
      ? VEHICLE_FFB_SPEED_FULL_KPH / VEHICLE_RPM_TO_KPH
      : (VEHICLE_SPEED_PROFILE_READY
        ? (VEHICLE_FFB_SPEED_FULL_KPH * 1000 / 60)
          / (VEHICLE_TIRE_ROLLOUT_MM / 1000)
          * VEHICLE_OVERALL_GEAR_RATIO
        : 0)),
  );
  const VEHICLE_DASHBOARD_RPM_REFERENCE_GEAR = Math.max(
    1,
    Math.min(
      RC_THROTTLE_GEAR_MAX_VALUES.length,
      getIntegerParam(
        'dashboardRpmReferenceGear',
        VEHICLE_SPEED_DEFAULT_PROFILE?.dashboardRpmReferenceGear || RC_GEAR_COUNT,
      ),
    ),
  );
  const VEHICLE_DASHBOARD_RPM_SCALE_FROM_THROTTLE_LIMIT = getBooleanParam(
    'dashboardRpmScaleFromThrottleLimit',
    !getUrlParams().has('dashboardRpmFull')
      && VEHICLE_SPEED_DEFAULT_PROFILE?.dashboardRpmScaleFromThrottleLimit === true,
  );
  const C5_DASHBOARD_GEAR_CUE_MS = 500;
  const VEHICLE_SPEED_CONFIDENCE = Math.max(
    0,
    Math.min(1, getNumberParam('speedConfidence', VEHICLE_SPEED_DEFAULT_PROFILE?.speedConfidence || 0.5)),
  );
  const RACE_BATTLE_MIN_OFFSET_PX = 30;
  const RACE_BATTLE_MAX_OFFSET_PX = 80;
  function readRaceAnnouncementLanguagePreference() {
    try {
      return window.localStorage?.getItem('momoRaceAnnounceLanguage') || '';
    } catch (_) {
      return '';
    }
  }
  const RACE_ANNOUNCE_ENABLED = getBooleanParam('raceAnnounce', true);
  const RACE_ANNOUNCE_LANGUAGE_STORAGE_KEY = 'momoRaceAnnounceLanguage';
  const raceAnnounceLanguageParam = getStringParam(['raceAnnounceLang'], 'off');
  const hasRaceAnnounceLanguageParam = new URLSearchParams(window.location.search).has('raceAnnounceLang');
  let raceAnnounceLanguage = raceAnnouncer.normalizeRemoteLanguage(
    hasRaceAnnounceLanguageParam
      ? raceAnnounceLanguageParam
      : readRaceAnnouncementLanguagePreference() || raceAnnounceLanguageParam,
    RACE_ANNOUNCE_ENABLED,
  );
  const RACE_ANNOUNCE_VOICE = getStringParam(['raceAnnounceVoice'], '');
  const RACE_ANNOUNCE_RATE = Math.max(0.5, Math.min(2.5, getNumberParam('raceAnnounceRate', 1.04)));
  const RACE_ANNOUNCE_VOLUME = Math.max(0, Math.min(1, getNumberParamAllowZero('raceAnnounceVolume', 0.95)));
	const RACE_RADIO_CUE_VOLUME = Math.max(
		0,
		Math.min(0.4, getNumberParamAllowZero('raceRadioCueVolume', 0.22)),
	);
  const RACE_SIGNAL_SOUND_ENABLED = getBooleanParam('raceSignalSound', true);
  const RACE_SIGNAL_SOUND_VOLUME = Math.max(
    0,
    Math.min(1, getNumberParamAllowZero('raceSignalSoundVolume', 0.35)),
  );

  const remoteVideo = document.getElementById('remote_video');
	const raceRadioCueAsset = document.getElementById('raceRadioCueAsset');
	const raceSignalRedAsset = document.getElementById('raceSignalRedAsset');
	const raceSignalStartAsset = document.getElementById('raceSignalStartAsset');
	const remoteRaceAudio = document.createElement('audio');
	remoteRaceAudio.autoplay = true;
	remoteRaceAudio.playsInline = true;
	remoteRaceAudio.hidden = true;
	remoteRaceAudio.volume = RACE_ANNOUNCE_VOLUME;
	remoteRaceAudio.setAttribute('aria-hidden', 'true');
	document.body.appendChild(remoteRaceAudio);
  const endpointInput = document.getElementById('endpoint');
  if (DUMMY_TRANSPORT === 'relay') endpointInput.readOnly = true;
  const dataTextInput = document.getElementById('data_text');
  const steeringInput = document.getElementById('steering');
  const throttleInput = document.getElementById('throttle');
  const steeringValue = document.getElementById('steeringValue');
  const throttleValue = document.getElementById('throttleValue');
  const rcJoystick = document.getElementById('rcJoystick');
  const rcJoystickThumb = document.getElementById('rcJoystickThumb');
  const wsState = document.getElementById('wsState');
  const iceState = document.getElementById('iceState');
  const dcState = document.getElementById('dcState');
  const hostState = document.getElementById('hostState');
  const pilotIdentity = document.getElementById('pilotIdentity');
  const pilotPortrait = document.getElementById('pilotPortrait');
  const pilotPortraitImage = document.getElementById('pilotPortraitImage');
  const pilotPortraitInitials = document.getElementById('pilotPortraitInitials');
  const pilotDisplayName = document.getElementById('pilotDisplayName');
  const pilotTeamName = document.getElementById('pilotTeamName');
  const pilotDisplayNumber = document.getElementById('pilotDisplayNumber');
  const pilotComment = document.getElementById('pilotComment');
  const linkState = document.getElementById('linkState');
  const videoState = document.getElementById('videoState');
  const fpsState = document.getElementById('fpsState');
  const renderFpsState = document.getElementById('renderFpsState');
  const netState = document.getElementById('netState');
  const jitterState = document.getElementById('jitterState');
  const rttState = document.getElementById('rttState');
  const dcRttState = document.getElementById('dcRttState');
  const latencyState = document.getElementById('latencyState');
  const dropState = document.getElementById('dropState');
  const bufferState = document.getElementById('bufferState');
  const decodeTimeState = document.getElementById('decodeTimeState');
  const packetLossState = document.getElementById('packetLossState');
  const packetLostTotalState = document.getElementById('packetLostTotalState');
  const uptimeState = document.getElementById('uptimeState');
  const retryState = document.getElementById('retryState');
  const lastEventState = document.getElementById('lastEventState');
  const diagState = document.getElementById('diagState');
  const videoAgeState = document.getElementById('videoAgeState');
  const rcState = document.getElementById('rcState');
  const telemetryState = document.getElementById('telemetryState');
  const motionState = document.getElementById('motionState');
  const motionEventHud = document.getElementById('motionEventHud');
  const motionEventIndicators = Array.from(document.querySelectorAll('.motion-event-indicator'));
  const motionEventAnnouncement = document.getElementById('motionEventAnnouncement');
  const m5AudioState = document.getElementById('m5AudioState');
  const modeState = document.getElementById('modeState');
  const deviceState = document.getElementById('deviceState');
  const endpointHostState = document.getElementById('endpointHostState');
  const racePhase = document.getElementById('racePhase');
  const raceStartSignal = document.getElementById('raceStartSignal');
  const raceStartSignalLights = Array.from(document.querySelectorAll('[data-race-signal-light]'));
  const raceLapCount = document.getElementById('raceLapCount');
  const raceLapCurrentNumber = document.getElementById('raceLapCurrentNumber');
  const raceLapTotalCount = document.getElementById('raceLapTotalCount');
  const raceCurrentLap = document.getElementById('raceCurrentLap');
  const raceLastLap = document.getElementById('raceLastLap');
  const raceBestLap = document.getElementById('raceBestLap');
  const raceTotalTime = document.getElementById('raceTotalTime');
  const raceTotalCard = raceTotalTime?.closest('.race-total');
  const racePosition = document.getElementById('racePosition');
  const racePositionCard = racePosition?.closest('.race-position');
  const raceBattle = document.getElementById('raceBattle');
  const raceBattleState = document.getElementById('raceBattleState');
  const raceBattleAhead = document.getElementById('raceBattleAhead');
  const raceBattleAheadPosition = document.getElementById('raceBattleAheadPosition');
  const raceBattleAheadName = document.getElementById('raceBattleAheadName');
  const raceBattleAheadGap = document.getElementById('raceBattleAheadGap');
  const raceBattleSelfPosition = document.getElementById('raceBattleSelfPosition');
  const raceBattleSelfName = document.getElementById('raceBattleSelfName');
  const raceBattleBehind = document.getElementById('raceBattleBehind');
  const raceBattleBehindPosition = document.getElementById('raceBattleBehindPosition');
  const raceBattleBehindName = document.getElementById('raceBattleBehindName');
  const raceBattleBehindGap = document.getElementById('raceBattleBehindGap');
  const raceCourseMap = document.getElementById('raceCourseMap');
  courseLayout?.applyToSvg(raceCourseMap);
  const raceCoursePath = document.getElementById('raceCoursePath');
  const raceCourseMarkers = document.getElementById('raceCourseMarkers');
  let localizationMap = null;
  const raceSectorStrip = document.getElementById('raceSectorStrip');
  const raceSectorCells = Array.from(document.querySelectorAll('[data-race-sector]'));
  const rearAttention = document.getElementById('rearAttention');
  const rearAttentionKicker = document.getElementById('rearAttentionKicker');
  const rearAttentionLabel = document.getElementById('rearAttentionLabel');
  const rearAttentionGap = document.getElementById('rearAttentionGap');
  const rearAttentionDetail = document.getElementById('rearAttentionDetail');
  const raceMilestone = document.getElementById('raceMilestone');
  const raceMilestoneKicker = document.getElementById('raceMilestoneKicker');
  const raceMilestoneLabel = document.getElementById('raceMilestoneLabel');
  const raceMilestoneValue = document.getElementById('raceMilestoneValue');
  const raceMilestoneDetail = document.getElementById('raceMilestoneDetail');
  const raceResultSummary = document.getElementById('raceResultSummary');
  const raceResultPosition = document.getElementById('raceResultPosition');
  const raceResultTotalTime = document.getElementById('raceResultTotalTime');
  const raceResultBestLap = document.getElementById('raceResultBestLap');
  const raceResultAverageLap = document.getElementById('raceResultAverageLap');
  const raceResultCompletedLaps = document.getElementById('raceResultCompletedLaps');
  const pitStopwatch = document.getElementById('pitStopwatch');
  const pitStopwatchLabel = document.getElementById('pitStopwatchLabel');
  const pitStopwatchTime = document.getElementById('pitStopwatchTime');
  const raceLapHistory = document.getElementById('raceLapHistory');
  const btnReconnect = document.getElementById('btnReconnect');
  const btnFullscreen = document.getElementById('btnFullscreen');
  const btnFlip = document.getElementById('btnFlip');
  const btnMirror = document.getElementById('btnMirror');
  const btnAudio = document.getElementById('btnAudio');
  const btnAudioFilter = document.getElementById('btnAudioFilter');
  const btnM5Audio = document.getElementById('btnM5Audio');
  const btnM5AudioStart = document.getElementById('btnM5AudioStart');
  const raceAnnounceLanguageSelect = document.getElementById('raceAnnounceLanguage');
  const btnMic = document.getElementById('btnMic');
  const micControl = btnMic?.closest('.mic-control');
  const micVolumeInput = document.getElementById('micVolume');
  const micMeter = document.getElementById('micMeter');
  const btnDebug = document.getElementById('btnDebug');
  const btnInputSetup = document.getElementById('btnInputSetup');
  const btnMenu = document.getElementById('btnMenu');
  const btnMenuClose = document.getElementById('btnMenuClose');
  const btnCarSelect = document.getElementById('btnCarSelect');
  const btnStartCalibration = document.getElementById('btnStartCalibration');
  const menuOverlay = document.getElementById('menuOverlay');
  const menuGrid = document.getElementById('menuGrid');
  const drivingModeButtons = document.querySelectorAll('[data-driving-mode]');
  const drivingModeStatus = document.getElementById('drivingModeStatus');
  const menuContext = document.getElementById('menuContext');
  const calibrationWizard = document.getElementById('calibrationWizard');
  const calibrationProgress = document.getElementById('calibrationProgress');
  const calibrationStepLabel = document.getElementById('calibrationStepLabel');
  const calibrationTitle = document.getElementById('calibrationTitle');
  const calibrationInstruction = document.getElementById('calibrationInstruction');
  const calibrationVisual = document.getElementById('calibrationVisual');
  const calibrationVisualKey = document.getElementById('calibrationVisualKey');
  const calibrationLive = document.getElementById('calibrationLive');
  const calibrationError = document.getElementById('calibrationError');
  const btnCalibrationCapture = document.getElementById('btnCalibrationCapture');
  const btnCalibrationSkip = document.getElementById('btnCalibrationSkip');
  const btnCalibrationBack = document.getElementById('btnCalibrationBack');
  const btnCalibrationRestart = document.getElementById('btnCalibrationRestart');
  const btnCalibrationCancel = document.getElementById('btnCalibrationCancel');
  const ffbPresetControls = document.getElementById('ffbPresetControls');
  const ffbStatus = document.getElementById('ffbStatus');
  const ffbPresetButtons = Array.from(document.querySelectorAll('[data-ffb-preset]'));
  const btnDrive = document.getElementById('btnDrive');
  const btnSend = document.getElementById('btnSend');
  const btnNeutral = document.getElementById('btnNeutral');
  const btnDisconnect = document.getElementById('btnDisconnect');
  const gearState = document.getElementById('gearState');
  const gearButtons = Array.from(document.querySelectorAll('.gear-button'));
  let ffbClient = null;
  let ffbOutputEnabled = false;
  let ffbForceActive = false;
  let ffbAcquireRequestedDeviceId = '';
  let ffbSendTimer = 0;
  let ffbReconnectTimer = 0;
  let ffbShuttingDown = false;
  let ffbNativeProtocolWarningShown = false;
  let ffbDashboardActive = false;
  let ffbDashboardLastSentAt = Number.NEGATIVE_INFINITY;
  let ffbDashboardGearCue = null;
  let lastMotionEventHudId = '';
  let gameplayNotificationSequence = 0;
  let cursorHideTimer = 0;
  let activeFfbPreset = FFB_INITIAL_PRESET;
  const driveHud = document.getElementById('driveHud');
  const driveHudMode = document.getElementById('driveHudMode');
  const driveImuState = document.getElementById('driveImuState');
  const driveHudSteeringControl = document.getElementById('driveHudSteeringControl');
  const driveHudSteeringTrack = document.getElementById('driveHudSteeringTrack');
  const driveHudSteeringMarker = document.getElementById('driveHudSteeringMarker');
  const driveHudSteering = document.getElementById('driveHudSteering');
  const driveHudThrottle = document.getElementById('driveHudThrottle');
  const driveHudThrottleValue = document.getElementById('driveHudThrottleValue');
  const driveHudBrake = document.getElementById('driveHudBrake');
  const driveHudBrakeValue = document.getElementById('driveHudBrakeValue');
  const driveHudGear = document.getElementById('driveHudGear');
  const driveHudGearSteps = Array.from(document.querySelectorAll('.drive-gear-step'));
  const driveHudConnection = document.getElementById('driveHudConnection');
  const driveGmeter = document.getElementById('driveGmeter');
  const driveGmeterDot = document.getElementById('driveGmeterDot');
  const driveGmeterScale = document.getElementById('driveGmeterScale');
  const vehicleTelemetryReadings = document.getElementById('vehicleTelemetryReadings');
  const vehicleSpeedGauge = document.getElementById('vehicleSpeedGauge');
  const vehicleSpeedLabel = document.getElementById('vehicleSpeedLabel');
  const vehicleSpeedValue = document.getElementById('vehicleSpeedValue');
  const vehicleSpeedUnit = document.getElementById('vehicleSpeedUnit');
  const vehicleSpeedStatus = document.getElementById('vehicleSpeedStatus');
  const vehicleVitals = document.getElementById('vehicleVitals');
  const vehicleVoltageVital = document.getElementById('vehicleVoltageVital');
  const vehicleVoltageValue = document.getElementById('vehicleVoltageValue');
  const vehicleVoltageStatus = document.getElementById('vehicleVoltageStatus');
  const vehicleEscTempVital = document.getElementById('vehicleEscTempVital');
  const vehicleEscTempValue = document.getElementById('vehicleEscTempValue');
  const vehicleEscTempStatus = document.getElementById('vehicleEscTempStatus');
  const vehicleMotorTempVital = document.getElementById('vehicleMotorTempVital');
  const vehicleMotorTempValue = document.getElementById('vehicleMotorTempValue');
  const vehicleMotorTempStatus = document.getElementById('vehicleMotorTempStatus');
  const driveMetrics = document.getElementById('driveMetrics');
  const driveDamagePanel = document.getElementById('driveDamagePanel');
  const driveDamageFill = document.getElementById('driveDamageFill');
  const driveDamageValue = document.getElementById('driveDamageValue');
	const vehicleResourceHud = document.getElementById('vehicleResourceHud');
	const vehicleResourceHp = document.getElementById('vehicleResourceHp');
	const vehicleResourceHpFill = document.getElementById('vehicleResourceHpFill');
	const vehicleResourceHpValue = document.getElementById('vehicleResourceHpValue');
	const vehicleResourceHpStatus = document.getElementById('vehicleResourceHpStatus');
	const vehicleResourceFuel = document.getElementById('vehicleResourceFuel');
	const vehicleResourceFuelFill = document.getElementById('vehicleResourceFuelFill');
	const vehicleResourceFuelValue = document.getElementById('vehicleResourceFuelValue');
	const vehicleResourceBoost = document.getElementById('vehicleResourceBoost');
	const vehicleResourceBoostFill = document.getElementById('vehicleResourceBoostFill');
	const vehicleResourceBoostValue = document.getElementById('vehicleResourceBoostValue');

  let ws = null;
  let peerConnection = null;
  let dataChannel = null;
  let telemetryChannel = null;
  let raceChannel = null;
	let raceAudioChannel = null;
  let driveChannel = null;
  let eventsChannel = null;
  let candidates = [];
  let hasReceivedSdp = false;
  let fpsFrameCount = 0;
  let fpsStartedAt = performance.now();
  let lastPresentedQuality = null;
  let lastVideoFrameAt = 0;
  let lastDecodedFrameAt = 0;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let reconnectReason = '';
  let reconnectAfter = 0;
  let shouldReconnect = AUTO_START;
  let connectStartedAt = 0;
  let connectedAt = 0;
  let visibleSince = performance.now();
  let reconnectCount = 0;
  let transportGeneration = 0;
  let lastEvent = 'start';
  let lastReconnectAt = 0;
  let lastReconnectReason = '';
  let lastWsClose = 'n/a';
  let eventLog = [];
  const eventCounters = {
    videoLost: 0,
    noVideo: 0,
    wsClosed: 0,
    wsError: 0,
    peerClosed: 0,
    dcClosed: 0,
    roomFull: 0,
    iceFailed: 0,
    pcFailed: 0,
  };
  const receiverMetrics = FpvVideoReceiverMetrics.create();
  let receiverMetricsPeer = null;
  let statsRequestPeer = null;
  let lastWebRtcStatsSnapshot = null;
  let driveRequested = false;
  let rcDriveEnabled = false;
  let currentGear = RC_INITIAL_GEAR;
  let rcTxTimer = null;
  let rcBrakeTimer = null;
  let lastRcCommand = 'S:1500,T:1500';
  let operationTutorial = null, tutorialDriveSerial = 0, tutorialTxSequence = 0, tutorialTx = null;
  let standbyReturn = null, standbyInput = null, standbyInputSequence = 0;
  let lastTelemetry = 'n/a';
  const telemetryTracker = window.FpvTelemetry?.TelemetryTracker
    ? new window.FpvTelemetry.TelemetryTracker()
    : null;
  const motionExtractor = window.FpvTelemetry?.MotionFeatureExtractor
    ? new window.FpvTelemetry.MotionFeatureExtractor()
    : null;
  const imuDriveCalibration = imuDriveModule.createController({
    now: () => performance.now(),
    sendCommand: (command) => sendCommand(command, { trackRc: false }),
    onChange: handleImuDriveCalibrationChange,
  });
  const relayEventInbox = window.FpvTelemetry?.RelayEventInbox
    ? new window.FpvTelemetry.RelayEventInbox()
    : null;
  let latestMotion = null;
  let displayedVehicleSpeedKph = null;
  let lastVehicleSpeedSourceAt = null;
  let vehicleHealth = null;
	let vehicleGameplay = null;
  let pendingDrivingMode = null;
  let drivingModeRequestTimer = null;
  let drivingModeMessage = '';
	let vehiclePitPresence = null;
	let pitStopwatchState = null;
	let vehicleResourceAnimation = null;
	let vehicleResourceAnimationFrame = 0;
	const vehicleResourceDisplay = { hp: null, fuel: null };
  let m5AudioPlayer = null;
  let m5AudioPreferredEnabled = loadM5AudioPreference();
  let dcPingSeq = 0;
  let dcRttMs = null;
  let lastDcPongAt = 0;
  let lastTelemetryHostHint = '';
  const pendingDcPings = new Map();
  const pressedControlKeys = new Set();
  let activeRcJoystickPointerId = null;
  let virtualJoystickVisualKey = '';
  const gamepadButtonState = new Map();
  const calibrationButtonState = new Map();
  let gamepadSeen = false;
  let lastGamepadAt = 0;
  let lastGamepadStatus = 'n/a';
  let calibrationState = null;
  const driveHudState = {
    steering: 0,
    throttle: 0,
    brake: 0,
  };
  let driveHudRenderFrame = null;
  let driveHudLastRenderedAt = 0;
  let driveHudLastRenderKey = '';
  let simulationHudSnapshot = null;
  let telemetryUiDirty = false;
  let vehicleResourceLayoutFrame = null;
  let vehicleResourceResizeObserver = null;
  let racePositionNumberNode = null;
  let racePositionTotalNode = null;
  let controlUiModeKey = '';
  const vehicleVitalStates = {
    voltage: 'waiting',
    escTemperature: 'waiting',
    motorTemperature: 'waiting',
  };
  let ayameIceServers = [];
  let audioContext = null;
  let audioSourceNode = null;
  let audioGainNode = null;
  let audioFilterNodes = [];
  let audioFilterEnabled = false;
  let audioSender = null;
  let micEnabled = false;
  let micStream = null;
  let micAudioContext = null;
  let micSourceNode = null;
  let micGainNode = null;
  let micAnalyserNode = null;
  let micDestinationNode = null;
  let micOutputTrack = null;
  let micMeterTimer = null;
  let roomLease = null;
  let roomLockStatus = null;
  let roomLockBusy = false;
  let roomLockStatusTimer = null;
  let roomLockHeartbeatTimer = null;
  let roomLockHeartbeatFailures = 0;
  let activeRaceRunId = '';
  let raceServerClockOffsetMs = 0;
  let raceStartSignalGreenUntil = 0;
  let acceptedRaceRunId = '';
  let acceptedRaceSequence = null;
  let acceptedRaceServerTimeMs = null;
  const acceptedRaceRunIds = new Set();
  let raceBattleLayoutFrame = null;
  let raceMapAnimationFrame = 0;
  let raceMapRenderedAt = 0;
  let raceCourseLength = 0;
  let raceCourseLookup = null;
  const raceCourseMarkerNodes = new Map();
  const raceCourseMotionByCar = new raceUiPerformance.RouteMotionTracker();
  const raceMapRenderSampler = raceUiPerformance.createDurationSampler();
  const raceMapLongTaskTracker = raceUiPerformance.createLongTaskTracker();
  let raceMapMetricLogCounter = 0;
  let lastRaceLapAnnouncementKey = '';
  let lastRaceMilestoneKey = '';
  let lastRaceGoalKey = '';
  let lastRaceSummaryKey = '';
  let scheduledRaceSummaryKey = '';
  let raceSummaryTimer = null;
  let raceSignalAudioContext = null;
	const raceSignalBuffers = { red: null, start: null };
	let raceSignalBufferPromise = null;
	let raceSignalAssetLoadFailed = false;
	let raceRadioCueBuffer = null;
	let raceRadioCueBufferPromise = null;
  let raceSignalSoundUnlocked = false;
  let lastRaceSignalSoundKey = '';
  let selectedRaceAnnouncementVoiceName = '';
	let remoteRaceAudioEnabled = false;
	let remoteRaceAudioPlaybackPromise = null;
	let remoteRaceAudioPlaybackBlocked = '';
	let remoteRaceAudioModes = new Set(['remote']);
	let browserKokoroClient = null;
	let browserKokoroState = 'idle';
	let browserKokoroWarmupState = 'idle';
	let browserKokoroWarmupDeferredPhase = '';
	let browserKokoroWarmupReason = '';
	let browserKokoroFailure = '';
	let browserKokoroActiveSource = null;
	let browserKokoroActiveEventId = '';
	const remoteRaceAudioTracker = raceAnnouncer.createRemoteAudioTracker();
  const remainingTimeTracker = raceAnnouncer.createRemainingTimeTracker();
  const pilotCalloutPlanner = pilotCalloutModule.createPlanner({
    now: () => performance.now(),
    warningGapMs: RACE_REAR_WARNING_GAP_MS,
    criticalGapMs: RACE_REAR_CRITICAL_GAP_MS,
    maximumGapMs: RACE_BATTLE_MAX_GAP_MS,
  });
  const receivedRaceLapHistory = new Map();
  let renderedRaceLapHistorySignature = '';
  const rearAttentionTracker = window.MomoRaceBattle?.createRearAttentionTracker({
    warningGapMs: RACE_REAR_WARNING_GAP_MS,
    criticalGapMs: RACE_REAR_CRITICAL_GAP_MS,
    releaseGapMs: RACE_REAR_RELEASE_GAP_MS,
    warningClosingMs: RACE_REAR_WARNING_CLOSING_MS,
    criticalClosingMs: RACE_REAR_CRITICAL_CLOSING_MS,
  }) || null;
  const blueFlagTracker = window.MomoRaceBattle?.createBlueFlagTracker({
    warningGapMs: RACE_BLUE_FLAG_WARNING_GAP_MS,
    releaseGapMs: RACE_BLUE_FLAG_RELEASE_GAP_MS,
  }) || null;
  const sectorStatusTracker = window.MomoRaceBattle?.createSectorStatusTracker({
    completedLapHoldMs: 2000,
    now: () => performance.now(),
  }) || null;
  const notificationController = notificationModule.createNotificationController({
    now: () => performance.now(),
    onChange: renderActiveNotification,
  });
  const raceState = {
    phase: 'STANDBY',
    phaseCode: 'idle',
    flag: 'none',
    directionStatus: 'unknown',
    startSignalMode: 'green',
    sessionType: '',
    status: '',
    carId: '',
    identity: null,
    lap: null,
    lapCount: null,
    position: null,
    fieldSize: null,
    totalTimeMs: null,
    allTimeMode: 'elapsed',
    currentLapMs: null,
    lastLapMs: null,
    bestLapMs: null,
    overallBestLapMs: null,
    startAtMs: null,
    serverTimeMs: null,
    laps: [],
    rivals: [],
    sectors: [],
    clockRunning: false,
    sampledAt: 0,
  };
  let activeRaceSafetyNotificationId = '';
  let activeRaceDirectionNotificationId = '';
  const gamepadPedalIdle = {
    throttle: gamepadInput.throttleIdle,
    brake: gamepadInput.brakeIdle,
  };

  function getUrlParams() {
    const params = new URLSearchParams(location.search);
    const hash = location.hash.replace(/^#\??/, '');
    if (!hash) {
      return params;
    }
    const hashParams = new URLSearchParams(hash);
    hashParams.forEach((value, key) => {
      if (!params.has(key)) {
        params.set(key, value);
      }
    });
    return params;
  }

  function updateOsdScale() {
    const viewport = window.visualViewport;
    const width = viewport?.width || window.innerWidth;
    const height = viewport?.height || window.innerHeight;
    // FHD を基準にしていた従来値では、1440p のウルトラワイドで OSD が小さすぎた。
    // 720p 以下は従来どおり、FHD 以上は従来比 1.5 倍まで拡大する。
    const isUltrawide = width / Math.max(height, 1) >= 2;
    const ultrawideBoost = isUltrawide ? 1.12 : 1;
    const scale = Math.max(1, Math.min(3, ultrawideBoost * 1.5 * width / 1920, ultrawideBoost * 1.5 * height / 1080));
    setStylePropertyIfChanged(document.documentElement, '--osd-scale', scale.toFixed(4));
    window.requestAnimationFrame(() => {
      const driveHudHeight = driveHud?.offsetHeight || 0;
      const scaledOverflow = driveHudHeight * Math.max(0, scale - 1);
      document.documentElement.style.setProperty(
        '--drive-hud-bottom',
        `${Math.round(20 + scaledOverflow)}px`,
      );
      updateVehicleResourcePosition(scale, height);
      scheduleRaceBattleLayout();
    });
  }

	function updateVehicleResourcePosition(scale = null, viewportHeight = null) {
		if (!vehicleResourceHud || vehicleResourceHud.hidden || !driveHudConnection
			|| !document.body.classList.contains('drive-ui') || window.innerWidth <= 720) {
			return;
		}
		const effectiveScale = Number.isFinite(scale)
			? scale
			: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--osd-scale')) || 1;
		const height = Number.isFinite(viewportHeight)
			? viewportHeight
			: (window.visualViewport?.height || window.innerHeight);
		const connectionTop = driveHudConnection.getBoundingClientRect().top;
		const resourceHeight = vehicleResourceHud.offsetHeight * effectiveScale;
		if (!Number.isFinite(connectionTop) || resourceHeight <= 0) return;
		setStylePropertyIfChanged(document.documentElement,
			'--vehicle-resource-bottom',
			`${Math.max(132, Math.round(height - connectionTop - resourceHeight))}px`,
		);
	}

  // Resource values do not change placement. Measure only when the HUD's size,
  // visibility or viewport changes, outside the telemetry receive callback.
  function scheduleVehicleResourceLayout() {
    if (vehicleResourceLayoutFrame !== null) return;
    vehicleResourceLayoutFrame = window.requestAnimationFrame(() => {
      vehicleResourceLayoutFrame = null;
      updateVehicleResourcePosition();
    });
  }

  function scheduleRaceBattleLayout() {
    if (raceBattleLayoutFrame !== null) {
      return;
    }
    raceBattleLayoutFrame = window.requestAnimationFrame(() => {
      raceBattleLayoutFrame = null;
      if (racePositionCard && raceBattle) {
        const bottom = racePositionCard.getBoundingClientRect().bottom;
        if (Number.isFinite(bottom) && bottom > 0) {
          document.documentElement.style.setProperty('--race-battle-top', `${Math.ceil(bottom + 14)}px`);
        }
      }
      if (raceTotalCard && (raceMilestone || rearAttention || pitStopwatch)) {
        const bottom = raceTotalCard.getBoundingClientRect().bottom;
        if (Number.isFinite(bottom) && bottom > 0) {
          const milestoneTop = Math.ceil(bottom + 14);
          document.documentElement.style.setProperty('--race-milestone-top', `${milestoneTop}px`);
          let attentionTop = milestoneTop;
          if (raceMilestone && !raceMilestone.hidden) {
            const milestoneBottom = raceMilestone.getBoundingClientRect().bottom;
            if (Number.isFinite(milestoneBottom) && milestoneBottom > attentionTop) {
              attentionTop = Math.ceil(milestoneBottom + 10);
            }
          }
          document.documentElement.style.setProperty('--rear-attention-top', `${attentionTop}px`);
          let pitTop = attentionTop;
          if (rearAttention && !rearAttention.hidden) {
            const rearBottom = rearAttention.getBoundingClientRect().bottom;
            if (Number.isFinite(rearBottom) && rearBottom > attentionTop) {
              pitTop = Math.ceil(rearBottom + 10);
            }
          }
          document.documentElement.style.setProperty('--pit-stopwatch-top', `${pitTop}px`);
        }
      }
    });
  }

  function normalizeControlUiMode(value) {
    const mode = String(value || '').toLowerCase();
    return ['auto', 'manual', 'drive', 'test'].includes(mode) ? mode : 'auto';
  }

  // Re-evaluate input settings only when a matching wheel profile is applied with Drive Off.
  function readGamepadInputSettings() {
    const GAMEPAD_INDEX = getNumberParamWithProfile('gamepadIndex', 'index', 0, true);
    const GAMEPAD_STEERING_AXIS = getNumberParamWithProfile('gamepadSteeringAxis', 'steeringAxis', 0, true);
    const GAMEPAD_STEERING_INVERT = getBooleanParamWithProfile('gamepadSteeringInvert', 'steeringInvert', false);
    const GAMEPAD_STEERING_DEADZONE = getNumberParamWithProfile('gamepadSteeringDeadzone', 'steeringDeadzone', 0.03);
    const GAMEPAD_STEERING_CENTER = getNumberParamWithProfile('gamepadSteeringCenter', 'steeringCenter', 0);
    const GAMEPAD_STEERING_LEFT = getNumberParamWithProfile('gamepadSteeringLeft', 'steeringLeft', -1);
    const GAMEPAD_STEERING_RIGHT = getNumberParamWithProfile('gamepadSteeringRight', 'steeringRight', 1);
    const GAMEPAD_STEERING_CALIBRATED =
      hasNumberParamWithProfile('gamepadSteeringCenter', 'steeringCenter') &&
      hasNumberParamWithProfile('gamepadSteeringLeft', 'steeringLeft') &&
      hasNumberParamWithProfile('gamepadSteeringRight', 'steeringRight');
    const GAMEPAD_STEERING_GAIN = getEffectiveSteeringGain(
      getNumberParamWithProfile('gamepadSteeringGain', 'steeringGain', GAMEPAD_STEERING_CALIBRATED ? 1.0 : 3.75),
      GAMEPAD_STEERING_CALIBRATED,
    );
    const GAMEPAD_THROTTLE_AXIS = getNumberParamWithProfile('gamepadThrottleAxis', 'throttleAxis', 5, true);
    const GAMEPAD_THROTTLE_BUTTON = getNumberParamWithProfile('gamepadThrottleButton', 'throttleButton', -1, true);
    const GAMEPAD_THROTTLE_INVERT = getBooleanParamWithProfile('gamepadThrottleInvert', 'throttleInvert', false);
    const GAMEPAD_THROTTLE_IDLE = getNumberParamWithProfile('gamepadThrottleIdle', 'throttleIdle', 1);
    const GAMEPAD_THROTTLE_PRESSED = getNumberParamWithProfile('gamepadThrottlePressed', 'throttlePressed', -1);
    const GAMEPAD_THROTTLE_IDLE_CONFIGURED = hasNumberParamWithProfile('gamepadThrottleIdle', 'throttleIdle');
    const GAMEPAD_BRAKE_AXIS = getNumberParamWithProfile('gamepadBrakeAxis', 'brakeAxis', 6, true);
    const GAMEPAD_BRAKE_BUTTON = getNumberParamWithProfile('gamepadBrakeButton', 'brakeButton', -1, true);
    const GAMEPAD_BRAKE_INVERT = getBooleanParamWithProfile('gamepadBrakeInvert', 'brakeInvert', false);
    const GAMEPAD_BRAKE_IDLE = getNumberParamWithProfile('gamepadBrakeIdle', 'brakeIdle', 1);
    const GAMEPAD_BRAKE_PRESSED = getNumberParamWithProfile('gamepadBrakePressed', 'brakePressed', -1);
    const GAMEPAD_BRAKE_IDLE_CONFIGURED = hasNumberParamWithProfile('gamepadBrakeIdle', 'brakeIdle');
    const GAMEPAD_PEDAL_DEADZONE = getNumberParamWithProfile('gamepadPedalDeadzone', 'pedalDeadzone', 0.05);
    const GAMEPAD_DRIVE_BUTTON = getNumberParamWithProfile('gamepadDriveButton', 'driveButton', 8, true);
    const GAMEPAD_PADDLE_LEFT_BUTTON = getNumberParamWithProfile('gamepadPaddleLeftButton', 'paddleLeftButton', 0, true);
    const GAMEPAD_PADDLE_RIGHT_BUTTON = getNumberParamWithProfile('gamepadPaddleRightButton', 'paddleRightButton', 1, true);
    const GAMEPAD_FFB_PRESET_BUTTON = getNumberParamWithProfile('gamepadFfbPresetButton', 'ffbPresetButton', -1, true);
    const GAMEPAD_MENU_BUTTON = getNumberParamWithProfile('gamepadMenuButton', 'menuButton', -1, true);
    return {
      index: GAMEPAD_INDEX,
      steeringAxis: GAMEPAD_STEERING_AXIS,
      steeringInvert: GAMEPAD_STEERING_INVERT,
      steeringDeadzone: GAMEPAD_STEERING_DEADZONE,
      steeringCenter: GAMEPAD_STEERING_CENTER,
      steeringLeft: GAMEPAD_STEERING_LEFT,
      steeringRight: GAMEPAD_STEERING_RIGHT,
      steeringCalibrated: GAMEPAD_STEERING_CALIBRATED,
      steeringGain: GAMEPAD_STEERING_GAIN,
      throttleAxis: GAMEPAD_THROTTLE_AXIS,
      throttleButton: GAMEPAD_THROTTLE_BUTTON,
      throttleInvert: GAMEPAD_THROTTLE_INVERT,
      throttleIdle: GAMEPAD_THROTTLE_IDLE,
      throttlePressed: GAMEPAD_THROTTLE_PRESSED,
      throttleIdleConfigured: GAMEPAD_THROTTLE_IDLE_CONFIGURED,
      brakeAxis: GAMEPAD_BRAKE_AXIS,
      brakeButton: GAMEPAD_BRAKE_BUTTON,
      brakeInvert: GAMEPAD_BRAKE_INVERT,
      brakeIdle: GAMEPAD_BRAKE_IDLE,
      brakePressed: GAMEPAD_BRAKE_PRESSED,
      brakeIdleConfigured: GAMEPAD_BRAKE_IDLE_CONFIGURED,
      pedalDeadzone: GAMEPAD_PEDAL_DEADZONE,
      driveButton: GAMEPAD_DRIVE_BUTTON,
      paddleLeftButton: GAMEPAD_PADDLE_LEFT_BUTTON,
      paddleRightButton: GAMEPAD_PADDLE_RIGHT_BUTTON,
      ffbPresetButton: GAMEPAD_FFB_PRESET_BUTTON,
      menuButton: GAMEPAD_MENU_BUTTON,
    };
  }

  function getGamepadProfileStorageKey() {
    const device = new URLSearchParams(location.search).get('device')?.trim();
    return device ? `${GAMEPAD_PROFILE_STORAGE_KEY_LEGACY}:${encodeURIComponent(device)}`
                  : GAMEPAD_PROFILE_STORAGE_KEY_LEGACY;
  }

  function loadGamepadProfile() {
    try {
      const raw = window.localStorage?.getItem(GAMEPAD_PROFILE_STORAGE_KEY);
      if (!raw) {
        return {};
      }
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function getNumberParamWithProfile(paramName, profileName, defaultValue, integer = false) {
    const params = getUrlParams();
    const raw = params.get(paramName);
    if (raw !== null) {
      const value = Number(raw);
      if (Number.isFinite(value)) {
        return integer ? Math.trunc(value) : value;
      }
      return defaultValue;
    }
    const profileValue = GAMEPAD_PROFILE[profileName];
    if (Number.isFinite(profileValue)) {
      return integer ? Math.trunc(profileValue) : profileValue;
    }
    return defaultValue;
  }

  function hasNumberParamWithProfile(paramName, profileName) {
    const params = getUrlParams();
    if (params.has(paramName)) {
      return Number.isFinite(Number(params.get(paramName)));
    }
    return Number.isFinite(GAMEPAD_PROFILE[profileName]);
  }

  function getBooleanParamWithProfile(paramName, profileName, defaultValue) {
    const params = getUrlParams();
    const raw = params.get(paramName);
    if (raw !== null) {
      return raw !== '0' && raw !== 'false';
    }
    const profileValue = GAMEPAD_PROFILE[profileName];
    if (typeof profileValue === 'boolean') {
      return profileValue;
    }
    return defaultValue;
  }

  function getEffectiveSteeringGain(rawGain, calibrated) {
    if (!calibrated) {
      return rawGain;
    }
    if (Math.abs(rawGain - 4.0) < 0.001 || Math.abs(rawGain - 3.75) < 0.001) {
      return 1.0;
    }
    return rawGain;
  }

  function getInitialHost() {
    const params = getUrlParams();
    const host = params.get('host') || params.get('relayHost');
    if (host) {
      return host;
    }
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      return location.host || DEFAULT_HOST;
    }
    return DEFAULT_HOST;
  }

  function getNumberParam(name, defaultValue) {
    const params = getUrlParams();
    const value = Number(params.get(name));
    return Number.isFinite(value) && value > 0 ? value : defaultValue;
  }

  function getNumberParamAllowZero(name, defaultValue) {
    const params = getUrlParams();
    const raw = params.get(name);
    if (raw === null) {
      return defaultValue;
    }
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : defaultValue;
  }

  function getSignedNumberParam(name, defaultValue) {
    const params = getUrlParams();
    const raw = params.get(name);
    if (raw === null) {
      return defaultValue;
    }
    const value = Number(raw);
    return Number.isFinite(value) ? value : defaultValue;
  }

  function getIntegerParam(name, defaultValue) {
    const params = getUrlParams();
    const raw = params.get(name);
    if (raw === null) {
      return defaultValue;
    }
    const value = Number(raw);
    return Number.isInteger(value) ? value : defaultValue;
  }

  function getBooleanParam(name, defaultValue) {
    const params = getUrlParams();
    const value = params.get(name);
    if (value === null) {
      return defaultValue;
    }
    return value !== '0' && value !== 'false';
  }

  function getStringParam(names, defaultValue = '') {
    const params = getUrlParams();
    for (const name of names) {
      const value = params.get(name);
      if (value !== null && value.trim() !== '') {
        return value.trim();
      }
    }
    return defaultValue;
  }

  function getStringListParam(names, defaultValue = []) {
    const raw = getStringParam(names, '');
    if (!raw) {
      return defaultValue;
    }
    return raw
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
  }

  function normalizeIceMode(value) {
    const mode = String(value || '').toLowerCase();
    return ['auto', 'turn', 'stun', 'none'].includes(mode) ? mode : 'auto';
  }

  function normalizeBaseUrl(value) {
    return String(value || '').replace(/\/+$/, '');
  }

  function defaultRoomLockUrl() {
    if (!AYAME_SIGNALING_URL) {
      return '';
    }
    try {
      const url = new URL(AYAME_SIGNALING_URL);
      url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
      url.pathname = '/fpv-lock';
      url.search = '';
      url.hash = '';
      return url.toString().replace(/\/+$/, '');
    } catch (_) {
      return '';
    }
  }

  function createRandomIdPart() {
    const bytes = new Uint8Array(6);
    if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
      globalThis.crypto.getRandomValues(bytes);
      return Array.from(bytes, (value) => value.toString(36).padStart(2, '0')).join('');
    }
    return Math.random().toString(36).slice(2, 12);
  }

  function createAyameClientId() {
    return `fpv-viewer-${Date.now().toString(36)}-${createRandomIdPart()}`;
  }

  function getAyameClientId() {
    const configured = getStringParam(['clientId', 'ayameClientId'], '');
    if (configured && configured.toLowerCase() !== 'auto') {
      return configured;
    }
    const storageKey = `fpvAyameClientIdV1:${AYAME_ROOM_ID || 'default'}`;
    try {
      const stored = window.sessionStorage?.getItem(storageKey) || '';
      if (/^fpv-viewer-[a-z0-9-]+$/i.test(stored)) {
        return stored;
      }
      const created = createAyameClientId();
      window.sessionStorage?.setItem(storageKey, created);
      return created;
    } catch (_) {
      return createAyameClientId();
    }
  }

  function isAyameSignaling() {
    return SIGNALING_MODE === 'ayame';
  }

  function isRelaySignaling() {
    return SIGNALING_MODE === 'relay';
  }

  function usesRelayTransport() {
    return RELAY_TRANSPORT;
  }

  function usesWebSocketDownlink() {
    return usesRelayTransport() && isRelaySignaling();
  }

  function getRelayDevice() {
    return getStringParam(['device'], '');
  }

  function isDebugEnabledByDefault() {
    const params = getUrlParams();
    const debug = params.get('debug');
    return debug === '1' || debug === 'true';
  }

  function isFlipEnabledByDefault() {
    const params = getUrlParams();
    const flip = params.get('flip');
    return flip !== '0' && flip !== 'false';
  }

  function isMirrorEnabledByDefault() {
    const params = getUrlParams();
    const mirror = params.get('mirror');
    return mirror === '1' || mirror === 'true';
  }

  function setDebugOsd(enabled) {
    document.body.classList.toggle('debug-osd', enabled);
    btnDebug.textContent = enabled ? 'Debug On' : 'Debug';
    btnDebug.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    updateHostUi();
    updateTelemetryUi();
  }

  function toggleDebugOsd() {
    setDebugOsd(!document.body.classList.contains('debug-osd'));
  }

  function setVideoFlip(enabled) {
    if (window.fpvCpuShadowCapture?.running === true) {
      console.warn('Video Flip is locked during CPU capture');
      return false;
    }
    document.body.classList.toggle('flip-video', enabled);
    btnFlip.textContent = enabled ? 'Flip On' : 'Flip';
    btnFlip.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    return true;
  }

  function toggleVideoFlip() {
    setVideoFlip(!document.body.classList.contains('flip-video'));
  }

  function setVideoMirror(enabled) {
    if (window.fpvCpuShadowCapture?.running === true) {
      console.warn('Video Mirror is locked during CPU capture');
      return false;
    }
    document.body.classList.toggle('mirror-video', enabled);
    btnMirror.textContent = enabled ? 'Mirror On' : 'Mirror';
    btnMirror.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    return true;
  }

  function toggleVideoMirror() {
    setVideoMirror(!document.body.classList.contains('mirror-video'));
  }

  function ensureAudioGraph() {
    if (audioContext && audioSourceNode && audioGainNode) {
      return true;
    }
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextCtor) {
      recordEvent('audio filter unavailable', 'no AudioContext');
      return false;
    }
    try {
      audioContext = audioContext || new AudioContextCtor();
      audioSourceNode = audioSourceNode || audioContext.createMediaElementSource(remoteVideo);
      audioGainNode = audioGainNode || audioContext.createGain();
      audioFilterNodes = AUDIO_FILTER_FREQS.map((frequency) => {
        const filter = audioContext.createBiquadFilter();
        filter.type = 'notch';
        filter.frequency.value = frequency;
        filter.Q.value = AUDIO_FILTER_Q;
        return filter;
      });
      connectAudioGraph();
      return true;
    } catch (error) {
      recordEvent('audio filter failed', error.message || String(error));
      return false;
    }
  }

  function connectAudioGraph() {
    if (!audioSourceNode || !audioGainNode || !audioContext) {
      return;
    }
    try {
      audioSourceNode.disconnect();
      audioFilterNodes.forEach((node) => node.disconnect());
      audioGainNode.disconnect();
    } catch (_) {
    }

    let node = audioSourceNode;
    if (audioFilterEnabled) {
      for (const filter of audioFilterNodes) {
        node.connect(filter);
        node = filter;
      }
    }
    node.connect(audioGainNode);
    audioGainNode.connect(audioContext.destination);
    audioGainNode.gain.value = remoteVideo.muted ? 0 : 1;
  }

  function setAudioFilterEnabled(enabled) {
    audioFilterEnabled = Boolean(enabled);
    if (btnAudioFilter) {
      btnAudioFilter.textContent = audioFilterEnabled ? 'Filter On' : 'Filter';
      btnAudioFilter.setAttribute('aria-pressed', audioFilterEnabled ? 'true' : 'false');
    }
    if (!audioFilterEnabled && !audioContext) {
      return;
    }
    if (ensureAudioGraph()) {
      connectAudioGraph();
    }
  }

  function toggleAudioFilter() {
    setAudioFilterEnabled(!audioFilterEnabled);
    audioContext?.resume?.().catch(() => {});
    remoteVideo.play?.().catch(() => {});
  }

  function setAudioEnabled(enabled) {
    remoteVideo.muted = !enabled;
    remoteVideo.volume = enabled ? 1 : 0;
    if (audioGainNode) {
      audioGainNode.gain.value = enabled ? 1 : 0;
    }
    btnAudio.textContent = enabled ? 'Audio On' : 'Audio';
    btnAudio.setAttribute('aria-pressed', enabled ? 'true' : 'false');
  }

  function toggleAudio() {
    setAudioEnabled(remoteVideo.muted);
    audioContext?.resume?.().catch(() => {});
    remoteVideo.play?.().catch(() => {});
  }

  function canUseMicrophone() {
    return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  function isMicrophoneOriginAllowed() {
    return window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  }

  function getMicVolume() {
    const value = Number(micVolumeInput?.value ?? MIC_DEFAULT_VOLUME);
    return Number.isFinite(value) ? Math.max(0, Math.min(200, value)) : MIC_DEFAULT_VOLUME;
  }

  function setMicMeterLevel(level) {
    if (!micMeter) {
      return;
    }
    micMeter.dataset.level = String(Math.max(0, Math.min(4, Math.round(level))));
  }

  function updateMicUi(detail = '') {
    if (!btnMic) {
      return;
    }
    const blocked = !canUseMicrophone() || !isMicrophoneOriginAllowed();
    btnMic.disabled = blocked;
    if (blocked) {
      btnMic.textContent = 'Mic Block';
      btnMic.title = 'Microphone requires HTTPS, localhost, or a browser insecure-origin exception.';
      btnMic.setAttribute('aria-pressed', 'false');
      setMicMeterLevel(0);
      return;
    }
    btnMic.textContent = micEnabled ? 'Mic On' : 'Mic';
    btnMic.title = detail || (micEnabled ? 'Sending browser microphone to the car speaker.' : 'Start sending browser microphone to the car speaker.');
    btnMic.setAttribute('aria-pressed', micEnabled ? 'true' : 'false');
    if (!micEnabled) {
      setMicMeterLevel(0);
    }
  }

  function setMicVolume(value = getMicVolume()) {
    const volume = Math.max(0, Math.min(200, Number(value) || 0));
    if (micVolumeInput && micVolumeInput.value !== String(volume)) {
      micVolumeInput.value = String(volume);
    }
    if (micGainNode) {
      micGainNode.gain.value = volume / 100;
    }
  }

  function startMicMeter() {
    if (micMeterTimer || !micAnalyserNode) {
      return;
    }
    const samples = new Uint8Array(micAnalyserNode.fftSize);
    micMeterTimer = window.setInterval(() => {
      if (!micEnabled || !micAnalyserNode) {
        setMicMeterLevel(0);
        return;
      }
      micAnalyserNode.getByteTimeDomainData(samples);
      let peak = 0;
      for (const value of samples) {
        peak = Math.max(peak, Math.abs(value - 128));
      }
      setMicMeterLevel(Math.min(4, Math.ceil((peak / 128) * 5)));
    }, MIC_METER_INTERVAL_MS);
  }

  function stopMicMeter() {
    if (micMeterTimer) {
      window.clearInterval(micMeterTimer);
      micMeterTimer = null;
    }
    setMicMeterLevel(0);
  }

  function stopLocalMic() {
    if (micStream) {
      for (const track of micStream.getTracks()) {
        try { track.stop(); } catch (_) {}
      }
    }
    if (micOutputTrack) {
      try { micOutputTrack.stop(); } catch (_) {}
    }
    try { micSourceNode?.disconnect(); } catch (_) {}
    try { micGainNode?.disconnect(); } catch (_) {}
    try { micAnalyserNode?.disconnect(); } catch (_) {}
    micStream = null;
    micSourceNode = null;
    micGainNode = null;
    micAnalyserNode = null;
    micDestinationNode = null;
    micOutputTrack = null;
    stopMicMeter();
  }

  async function attachMicTrackToSender() {
    if (!audioSender) {
      return;
    }
    await audioSender.replaceTrack(micEnabled ? micOutputTrack : null);
  }

  async function ensureLocalMic() {
    if (micOutputTrack && micOutputTrack.readyState === 'live') {
      setMicVolume();
      return;
    }
    if (!canUseMicrophone()) {
      throw new Error('microphone API unavailable');
    }
    if (!isMicrophoneOriginAllowed()) {
      throw new Error('microphone requires HTTPS or localhost');
    }

    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextCtor) {
      throw new Error('AudioContext unavailable');
    }

    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    micAudioContext = micAudioContext || new AudioContextCtor();
    await micAudioContext.resume?.();
    micSourceNode = micAudioContext.createMediaStreamSource(micStream);
    micGainNode = micAudioContext.createGain();
    micAnalyserNode = micAudioContext.createAnalyser();
    micAnalyserNode.fftSize = 256;
    micDestinationNode = micAudioContext.createMediaStreamDestination();
    micSourceNode.connect(micGainNode);
    micGainNode.connect(micAnalyserNode);
    micAnalyserNode.connect(micDestinationNode);
    micOutputTrack = micDestinationNode.stream.getAudioTracks()[0] || null;
    if (!micOutputTrack) {
      throw new Error('microphone output track unavailable');
    }
    micOutputTrack.enabled = true;
    setMicVolume();
    startMicMeter();
  }

  async function setMicEnabled(enabled) {
    if (EXPERIENCE_DEMO && enabled) return;
    if (!btnMic) {
      return;
    }
    if (!enabled) {
      micEnabled = false;
      await attachMicTrackToSender().catch(() => {});
      stopLocalMic();
      updateMicUi();
      return;
    }

    try {
      await ensureLocalMic();
      micEnabled = true;
      await attachMicTrackToSender();
      updateMicUi();
      recordEvent('mic on');
    } catch (error) {
      micEnabled = false;
      stopLocalMic();
      updateMicUi(error.message || String(error));
      recordEvent('mic failed', error.message || String(error));
    }
  }

  function toggleMic() {
    setMicEnabled(!micEnabled);
  }

  function setText(element, value) {
    if (!element) {
      return;
    }
    const next = value == null ? '' : String(value);
    if (element.textContent !== next) {
      element.textContent = next;
    }
  }

  function setAttributeIfChanged(element, name, value) {
    if (!element) return;
    const next = String(value);
    if (element.getAttribute(name) !== next) {
      element.setAttribute(name, next);
    }
  }

  function setDatasetIfChanged(element, name, value) {
    if (!element) return;
    const next = String(value);
    if (element.dataset[name] !== next) {
      element.dataset[name] = next;
    }
  }

  function setStylePropertyIfChanged(element, name, value) {
    if (!element) return;
    const next = String(value);
    if (element.style.getPropertyValue(name) !== next) {
      element.style.setProperty(name, next);
    }
  }

  function setOutputValueIfChanged(element, value) {
    if (!element) return;
    const next = String(value);
    if (element.value !== next) element.value = next;
  }

  function setClassStateIfChanged(element, name, enabled) {
    if (!element) return;
    const next = Boolean(enabled);
    if (element.classList.contains(name) !== next) {
      element.classList.toggle(name, next);
    }
  }

  function normalizeRaceNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.round(number) : null;
  }

  function normalizeOptionalRaceNumber(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
      return null;
    }
    return normalizeRaceNumber(value);
  }

  function formatRaceTime(milliseconds) {
    const value = normalizeOptionalRaceNumber(milliseconds);
    if (value === null) {
      return '--:--.---';
    }
    const minutes = Math.floor(value / 60000);
    const seconds = Math.floor((value % 60000) / 1000);
    const millis = value % 1000;
    return `${minutes}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
  }

  function normalizeAllTimeMode(value) {
    return value === 'countdown' ? 'countdown' : 'elapsed';
  }

  function getDisplayedRaceTime(milliseconds, mode = 'elapsed') {
    if (!raceState.clockRunning || raceState.sampledAt === 0) {
      return milliseconds;
    }
    const base = normalizeRaceNumber(milliseconds);
    if (base === null) {
      return null;
    }
    const elapsedSinceSample = Math.max(0, performance.now() - raceState.sampledAt);
    return mode === 'countdown'
      ? Math.max(0, base - elapsedSinceSample)
      : base + elapsedSinceSample;
  }

  function normalizeRaceLaps(laps) {
    if (!Array.isArray(laps)) {
      return null;
    }
    return laps
      .map((entry, index) => {
        const value = typeof entry === 'number' ? entry : entry?.timeMs;
        const timeMs = normalizeRaceNumber(value);
        if (timeMs === null) {
          return null;
        }
        const lap = normalizeRaceNumber(typeof entry === 'number' ? index + 1 : entry.lap) || index + 1;
        const achievement = entry?.achievement === 'personal_best' || entry?.achievement === 'overall_best'
          ? entry.achievement : '';
        return { lap, timeMs, achievement: entry?.reference === true ? '' : achievement, reference: entry?.reference === true };
      })
      .filter((entry) => entry !== null)
      .sort((left, right) => right.lap - left.lap);
  }

  function normalizeRaceLapDelta(value) {
    const number = Number(value);
    return Number.isInteger(number) ? number : null;
  }

  function normalizeRaceRouteProgress(value) {
    if (!value || typeof value !== 'object') {
      return null;
    }
    const gateId = typeof value.gateId === 'string' ? value.gateId.trim() : '';
    const gateIndex = Number(value.gateIndex);
    const gateCount = Number(value.gateCount);
    const courseProgress = Number(value.courseProgress);
    const nextCourseProgress = Number(value.nextCourseProgress);
    const raceTimeMs = Number(value.raceTimeMs);
    if (!gateId || !Number.isInteger(gateIndex) || !Number.isInteger(gateCount)
        || gateCount < 1 || gateCount > 50 || gateIndex < 0 || gateIndex >= gateCount
        || !Number.isFinite(courseProgress) || courseProgress < 0 || courseProgress >= 1
        || !Number.isFinite(nextCourseProgress) || nextCourseProgress <= courseProgress || nextCourseProgress > 1
        || !Number.isSafeInteger(raceTimeMs) || raceTimeMs < 0) {
      return null;
    }
    return { gateId, gateIndex, gateCount, courseProgress, nextCourseProgress, raceTimeMs };
  }

  function normalizeRaceRivals(rivals, lapHistory = [], allTimeMode = 'elapsed') {
    if (!Array.isArray(rivals)) {
      return null;
    }
    return rivals
      .map((entry) => {
        const carId = typeof entry?.carId === 'string' ? entry.carId.trim() : '';
        const position = normalizeRaceNumber(entry?.position);
        if (!carId || position === null || position < 1) {
          return null;
        }
        const driver = typeof entry.driver === 'string' && entry.driver.trim()
          ? entry.driver.trim()
          : '';
        const raceElapsedMs = window.MomoRaceBattle?.resolveRaceMapElapsedMs(
          entry,
          lapHistory,
          { allTimeMode },
        )
          ?? normalizeOptionalRaceNumber(entry.raceElapsedMs);
        return {
          carId,
          carNumber: normalizeOptionalRaceNumber(entry.carNumber),
          driver,
          position,
          status: typeof entry.status === 'string' ? entry.status.trim().toLowerCase() : '',
          lap: normalizeOptionalRaceNumber(entry.lap),
          sectorCount: normalizeOptionalRaceNumber(entry.sectorCount),
          currentSector: normalizeOptionalRaceNumber(entry.currentSector),
          currentLapMs: normalizeOptionalRaceNumber(entry.currentLapMs),
          lapTimeMs: normalizeOptionalRaceNumber(entry.lapTimeMs),
          bestLapMs: normalizeOptionalRaceNumber(entry.bestLapMs),
          allTimeMs: normalizeOptionalRaceNumber(entry.allTimeMs),
          raceElapsedMs,
          intervalToAheadMs: normalizeOptionalRaceNumber(entry.intervalToAheadMs),
          bestLapGapToAheadMs: normalizeOptionalRaceNumber(entry.bestLapGapToAheadMs),
          lapDeltaToAhead: normalizeRaceLapDelta(entry.lapDeltaToAhead),
          lappingCarBehindId: typeof entry.lappingCarBehindId === 'string'
            ? entry.lappingCarBehindId.trim()
            : '',
          lappingGapMs: normalizeOptionalRaceNumber(entry.lappingGapMs),
          lastMarkerIndex: normalizeOptionalRaceNumber(entry.lastMarkerIndex),
          lastMarkerRaceMs: normalizeOptionalRaceNumber(entry.lastMarkerRaceMs),
          routeProgress: normalizeRaceRouteProgress(entry.routeProgress),
        };
      })
      .filter((entry) => entry !== null)
      .sort((left, right) => left.position - right.position);
  }

  function formatRaceInterval(intervalToAheadMs, lapDeltaToAhead) {
    if (lapDeltaToAhead !== null && lapDeltaToAhead !== 0) {
      return `+${Math.abs(lapDeltaToAhead)} LAP`;
    }
    const milliseconds = normalizeRaceNumber(intervalToAheadMs);
    if (milliseconds === null) {
      return '--';
    }
    const seconds = milliseconds / 1000;
    return `+${seconds < 10 ? seconds.toFixed(3) : seconds.toFixed(1)}s`;
  }

  function getRaceBattleOffset(intervalToAheadMs, lapDeltaToAhead) {
    if (lapDeltaToAhead !== null && lapDeltaToAhead !== 0) {
      return RACE_BATTLE_MAX_OFFSET_PX;
    }
    const milliseconds = normalizeRaceNumber(intervalToAheadMs);
    if (milliseconds === null) {
      return 40;
    }
    const steppedMilliseconds = Math.round(milliseconds / RACE_BATTLE_GAP_STEP_MS)
      * RACE_BATTLE_GAP_STEP_MS;
    const gapRatio = Math.min(1, steppedMilliseconds / RACE_BATTLE_MAX_GAP_MS);
    return RACE_BATTLE_MIN_OFFSET_PX + Math.round(
      gapRatio * (RACE_BATTLE_MAX_OFFSET_PX - RACE_BATTLE_MIN_OFFSET_PX),
    );
  }

  function getRaceRivalLabel(rival, fallback) {
    if (!rival) {
      return fallback;
    }
    return rival.driver || rival.carId;
  }

  function getRaceBattle() {
    const rivals = raceState.rivals;
    if (!Array.isArray(rivals) || rivals.length === 0) {
      return { self: null, ahead: null, behind: null, state: 'waiting' };
    }
    const self = rivals.find((rival) => rival.carId === raceState.carId)
      || rivals.find((rival) => rival.position === raceState.position)
      || null;
    if (!self) {
      return { self: null, ahead: null, behind: null, state: 'waiting' };
    }
    const selfIndex = rivals.indexOf(self);
    const ahead = selfIndex > 0 ? rivals[selfIndex - 1] : null;
    const behind = selfIndex >= 0 && selfIndex < rivals.length - 1 ? rivals[selfIndex + 1] : null;
    const hasInterval = (ahead && (
      self.intervalToAheadMs !== null || self.lapDeltaToAhead !== null || self.bestLapGapToAheadMs !== null
    )) || (behind && (
      behind.intervalToAheadMs !== null || behind.lapDeltaToAhead !== null || behind.bestLapGapToAheadMs !== null
    ));
    return { self, ahead, behind, state: hasInterval ? 'live' : 'waiting' };
  }

  function renderRaceBattleRival(element, positionElement, nameElement, gapElement, rival, intervalToAheadMs, lapDeltaToAhead, fallback) {
    if (!element) {
      return;
    }
    const isAvailable = rival !== null;
    const gapMs = normalizeRaceNumber(intervalToAheadMs);
    element.classList.toggle('is-missing', !isAvailable);
    element.dataset.gapState = !isAvailable || gapMs === null
      ? 'none'
      : raceState.sessionType === 'qualify' ? 'normal'
      : gapMs <= RACE_REAR_CRITICAL_GAP_MS
        ? 'critical'
        : gapMs <= RACE_REAR_WARNING_GAP_MS ? 'pressure' : 'normal';
    element.style.setProperty('--battle-offset', `${getRaceBattleOffset(intervalToAheadMs, lapDeltaToAhead)}px`);
    setText(positionElement, isAvailable ? `P${rival.position}` : '--');
    setText(nameElement, getRaceRivalLabel(rival, fallback));
    setText(gapElement, isAvailable ? formatRaceInterval(intervalToAheadMs, lapDeltaToAhead) : '--');
  }

  function raceMapDriverLabel(rival) {
    const source = String(rival?.driver || rival?.carId || '--').trim();
    return Array.from(source).slice(0, 3).join('').toUpperCase() || '--';
  }

  function raceMapColor(rival, index) {
    const suffix = Number.parseInt(String(rival?.carId || '').match(/(\d+)$/)?.[1] || '', 10);
    const colorIndex = Number.isInteger(suffix) && suffix > 0 ? suffix - 1 : index;
    return RACE_MAP_COLORS[((colorIndex % RACE_MAP_COLORS.length) + RACE_MAP_COLORS.length)
      % RACE_MAP_COLORS.length];
  }

  function ensureRaceCourseMarker(rival, index) {
    let nodes = raceCourseMarkerNodes.get(rival.carId);
    if (nodes) {
      return nodes;
    }
    const marker = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    marker.classList.add('race-course-marker');
    marker.dataset.carId = rival.carId;
    marker.dataset.color = raceMapColor(rival, index);
    const core = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    core.setAttribute('r', '24');
    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    label.setAttribute('y', '8');
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    marker.append(core, label, title);
    raceCourseMarkers?.append(marker);
    nodes = { marker, core, label, title };
    raceCourseMarkerNodes.set(rival.carId, nodes);
    return nodes;
  }

  function raceMapLabelCarIds(rivals) {
    if (rivals.length <= 4) {
      return new Set(rivals.map((rival) => rival.carId));
    }
    const battle = getRaceBattle();
    const ids = new Set([
      raceState.carId,
      battle.self?.carId,
      battle.ahead?.carId,
      battle.behind?.carId,
      battle.self?.lappingCarBehindId,
    ].filter(Boolean));
    for (const rival of rivals) {
      if (rival.lappingCarBehindId || rival.status === 'finished' || rival.status === 'retired') {
        ids.add(rival.carId);
      }
    }
    return ids;
  }

  function raceMapMarkerRadius(rival, showLabel, fieldSize) {
    if (rival.carId === raceState.carId) return 24;
    if (showLabel) return 18;
    if (fieldSize > 48) return 7;
    if (fieldSize > 16) return 10;
    return 14;
  }

  function raceMapLapDuration(rival) {
    for (const value of [rival?.lapTimeMs, rival?.bestLapMs, raceState.lastLapMs, raceState.bestLapMs]) {
      const duration = normalizeRaceNumber(value);
      if (duration !== null && duration >= 3000) {
        return duration;
      }
    }
    return RACE_MAP_DEFAULT_LAP_MS;
  }

  function estimateRaceMapProgress(rival, now) {
    const running = raceState.phaseCode === 'green' && rival.status === 'racing';
    const elapsed = normalizeRaceNumber(rival.raceElapsedMs);
    return raceCourseMotionByCar.sample({
      runId: activeRaceRunId, carId: rival.carId, nowMs: now,
      raceElapsedMs: elapsed === null ? null : elapsed + (running ? Math.max(0, now - raceState.sampledAt) : 0),
      anchor: raceUiPerformance.mapAnchorFromStanding(rival, RACE_MAP_SECTOR_BOUNDARIES),
      lapDurationMs: raceMapLapDuration(rival), running,
      // Other cars' RPM is not carried by race_state. Never borrow our RPM
      // for a rival, and never turn display dead reckoning into an observation.
      rpm: rival.carId === raceState.carId
        ? raceUiPerformance.mapRpmSample(getCurrentEscSnapshot(now), now) : null,
      sourceFresh: now - raceState.sampledAt < 3000,
    });
  }

  function renderRaceCourseMap(now = performance.now()) {
    if (localizationMap) { localizationMap.render(now); return; }
    if (!courseLayout) {
      if (raceCourseMap) raceCourseMap.style.display = 'none';
      if (raceBattle) raceBattle.hidden = !RACE_MAP_ENABLED;
      setText(raceBattleState, 'MAP CONFIG ERROR');
      return;
    }
    if (!raceCourseMap || !raceCoursePath || !raceCourseMarkers || !raceBattle) {
      return;
    }
    if (!RACE_MAP_ENABLED) {
      raceBattle.hidden = true;
      return;
    }
    raceBattle.hidden = false;
    if (!raceCourseLookup) {
      raceCourseLookup = raceUiPerformance.createSvgPathLookup(raceCoursePath);
      raceCourseLength = raceCourseLookup?.length || 0;
    }
    if (!raceCourseLookup || !raceCourseLength) {
      return;
    }
    const renderStartedAt = RACE_MAP_METRICS_ENABLED ? performance.now() : 0;
    const activeCarIds = new Set();
    const rivals = raceState.rivals.slice(0, RACE_MAP_MAXIMUM_CARS);
    const labelCarIds = raceMapLabelCarIds(rivals);
    setDatasetIfChanged(
      raceCourseMap,
      'density',
      rivals.length > 48 ? 'crowded' : rivals.length > 16 ? 'dense' : 'normal',
    );
    rivals.forEach((rival, index) => {
      activeCarIds.add(rival.carId);
      const nodes = ensureRaceCourseMarker(rival, index);
      const motion = estimateRaceMapProgress(rival, now);
      if (!motion) { nodes.marker.setAttribute('hidden', ''); return; }
      nodes.marker.dataset.state = motion.state;
      nodes.marker.dataset.anchor = motion.anchorId;
      nodes.marker.dataset.speedSource = motion.speedSource;
      const point = raceUiPerformance.pointAtProgress(raceCourseLookup, motion.courseProgress);
      if (!point) return;
      const [offsetX, offsetY] = raceUiPerformance.markerOffset(index, rivals.length);
      const showLabel = labelCarIds.has(rival.carId);
      nodes.marker.removeAttribute('hidden');
      setDatasetIfChanged(nodes.marker, 'self', rival.carId === raceState.carId);
      setDatasetIfChanged(nodes.marker, 'color', raceMapColor(rival, index));
      setDatasetIfChanged(nodes.marker, 'labeled', showLabel);
      setAttributeIfChanged(nodes.core, 'r', raceMapMarkerRadius(rival, showLabel, rivals.length));
      setAttributeIfChanged(
        nodes.marker,
        'transform',
        `translate(${(point.x + offsetX).toFixed(2)} ${(point.y + offsetY).toFixed(2)})`,
      );
      nodes.label.toggleAttribute('hidden', !showLabel);
      if (showLabel) setText(nodes.label, raceMapDriverLabel(rival));
      setText(nodes.title, `${rival.driver || rival.carId} / P${rival.position} / ${motion.anchorId}基準・${motion.state === 'projected' ? '予測位置' : '観測待ち・保持位置'} / ${motion.speedSource}`);
    });
    for (const [carId, nodes] of raceCourseMarkerNodes) {
      if (!activeCarIds.has(carId)) {
        nodes.marker.remove();
        raceCourseMarkerNodes.delete(carId);
        raceCourseMotionByCar.delete(carId);
      }
    }
    raceCourseMap.dataset.state = rivals.length > 0 ? 'live' : 'waiting';
    if (RACE_MAP_METRICS_ENABLED) {
      raceMapRenderSampler.record(performance.now() - renderStartedAt);
      raceMapMetricLogCounter += 1;
      if (raceMapMetricLogCounter % 40 === 0) {
        console.info('[RACE MAP METRICS]', JSON.stringify({
          cars: rivals.length,
          markers: raceCourseMarkerNodes.size,
          render: raceMapRenderSampler.snapshot(),
          longTasks: raceMapLongTaskTracker.snapshot(),
        }));
      }
    }
  }

  function startRaceCourseMapAnimation() {
    if (raceMapAnimationFrame) {
      return;
    }
    const render = (now) => {
      if (!document.hidden && now - raceMapRenderedAt >= RACE_MAP_RENDER_INTERVAL_MS) {
        raceMapRenderedAt = now;
        renderRaceCourseMap(now);
      }
      raceMapAnimationFrame = window.requestAnimationFrame(render);
    };
    raceMapAnimationFrame = window.requestAnimationFrame(render);
  }

  function formatRaceSectorTime(milliseconds) {
    const value = normalizeRaceNumber(milliseconds);
    return value === null ? '--' : (value / 1000).toFixed(3);
  }

  function renderRaceSectors() {
    if (!raceSectorStrip) return;
    const sectors = Array.isArray(raceState.sectors) ? raceState.sectors : [];
    raceSectorStrip.setAttribute(
      'aria-label',
      sectors[0]?.sampleLap ? `Lap ${sectors[0].sampleLap} sector times` : 'Current lap sector times',
    );
    raceSectorCells.forEach((cell, index) => {
      const sector = sectors.find((item) => item?.sector === index + 1);
      const state = sector?.status || 'missing';
      cell.dataset.state = state;
      const value = cell.querySelector('strong');
      setText(value, formatRaceSectorTime(sector?.lastMs));
      cell.setAttribute('aria-label', `Sector ${index + 1}, ${state.replace('_', ' ')}, ${value?.textContent || '--'}`);
      if (sector?.isNewAchievement) {
        cell.dataset.achievement = sector.achievement;
        const animationToken = String(performance.now());
        cell.dataset.achievementAnimation = animationToken;
        cell.classList.remove('is-achievement');
        void cell.offsetWidth;
        cell.classList.add('is-achievement');
        window.setTimeout(() => {
          if (cell.dataset.achievementAnimation === animationToken) {
            cell.classList.remove('is-achievement');
          }
        }, 900);
      }
    });
  }

  function renderRaceBattle() {
    if (localizationMap) { localizationMap.render(); return; }
    if (!raceBattle) {
      return;
    }
    raceBattle.hidden = !RACE_MAP_ENABLED;
    if (!RACE_MAP_ENABLED) {
      return;
    }
    const battle = getRaceBattle();
    const state = RACE_BATTLE_DEMO ? 'demo' : battle.state;
    raceBattle.dataset.state = state;
    setText(raceBattleState, raceState.sessionType === 'qualify' ? 'BEST LAP GAP' : state === 'live' ? 'LIVE' : state === 'demo' ? 'DEMO' : 'WAITING');
    setText(raceBattleSelfPosition, battle.self ? `P${battle.self.position}` : '--');
    setText(raceBattleSelfName, getRaceRivalLabel(battle.self, 'YOU'));
    renderRaceBattleRival(
      raceBattleAhead,
      raceBattleAheadPosition,
      raceBattleAheadName,
      raceBattleAheadGap,
      battle.ahead,
      (raceState.sessionType === 'qualify' ? battle.self?.bestLapGapToAheadMs : battle.self?.intervalToAheadMs) ?? null,
      raceState.sessionType === 'qualify' ? null : battle.self?.lapDeltaToAhead ?? null,
      'NO AHEAD',
    );
    renderRaceBattleRival(
      raceBattleBehind,
      raceBattleBehindPosition,
      raceBattleBehindName,
      raceBattleBehindGap,
      battle.behind,
      (raceState.sessionType === 'qualify' ? battle.behind?.bestLapGapToAheadMs : battle.behind?.intervalToAheadMs) ?? null,
      raceState.sessionType === 'qualify' ? null : battle.behind?.lapDeltaToAhead ?? null,
      'NO BEHIND',
    );
    renderRaceSectors();
    renderRaceCourseMap();
  }

  function hideRearAttentionPresentation() {
    if (!rearAttention) return false;
    const wasVisible = !rearAttention.hidden;
    rearAttention.hidden = true;
    rearAttention.classList.remove('is-active');
    return wasVisible;
  }

  function hideRaceMilestonePresentation() {
    if (!raceMilestone) return false;
    const wasVisible = !raceMilestone.hidden;
    raceMilestone.hidden = true;
    raceMilestone.classList.remove('is-active');
    if (raceResultSummary) raceResultSummary.hidden = true;
    return wasVisible;
  }

  function hidePitStopwatchPresentation() {
    if (!pitStopwatch) return false;
    const wasVisible = !pitStopwatch.hidden;
    pitStopwatch.hidden = true;
    return wasVisible;
  }

  function clearGameplayNotificationPresentation() {
    motionEventHud?.classList.remove('is-flashing');
    if (motionEventHud) motionEventHud.dataset.impactClass = '';
    motionEventIndicators.forEach((indicator) => indicator.classList.remove('is-active'));
    vehicleResourceHp?.classList.remove('is-impacting');
    vehicleResourceBoost?.classList.remove('is-notifying');
  }

  function renderActiveNotification(active) {
    const layoutChanged = [
      hideRearAttentionPresentation(),
      hideRaceMilestonePresentation(),
      hidePitStopwatchPresentation(),
    ].some(Boolean);
    clearGameplayNotificationPresentation();
    const kind = active?.payload?.kind;
    switch (kind) {
      case 'rear-attention':
        renderRearAttention(active.payload.state);
        break;
      case 'blue-flag':
        renderBlueFlag(active.payload.state);
        break;
      case 'safety':
      case 'yellow-flag':
      case 'red-flag':
      case 'wrong-way':
        renderRaceSafetyMilestone(active.payload);
        break;
      case 'goal':
        renderRaceGoalMilestone(active.payload);
        break;
      case 'summary':
        renderRaceResultSummary(active.payload.summary);
        break;
      case 'lap':
        renderRaceLapMilestone(active.payload.announcement);
        break;
      case 'pit':
        renderPitStopwatch();
        break;
      case 'damage':
        renderDamageNotification(active.payload);
        break;
      case 'boost':
        renderBoostNotification(active.payload);
        break;
      default:
        break;
    }
    if (layoutChanged || kind) scheduleRaceBattleLayout();
  }

  function hideRearAttention(resetTracker = false) {
    notificationController.clearGroup(NOTIFICATION_GROUPS.ATTENTION);
    if (resetTracker) {
      rearAttentionTracker?.reset();
      blueFlagTracker?.reset();
    }
  }

  function renderRearAttention(state) {
    if (!rearAttention || !state?.active) {
      return;
    }
    const critical = state.severity === 'critical';
    const rivalName = state.driver || state.carId;
    const markerLabel = state.markerIndex === 0 ? 'LAP LINE' : `CP ${state.markerIndex}`;
    const trendLabel = state.trend === 'closing' && state.closingMs !== null
      ? `${(state.closingMs / 1000).toFixed(1)}s CLOSER`
      : state.trend === 'opening' && state.closingMs !== null
        ? `${(Math.abs(state.closingMs) / 1000).toFixed(1)}s OPENING`
        : state.trend === 'holding' ? 'GAP HOLDING' : 'LATEST GAP';
    const severity = critical ? 'critical' : 'warning';
    if (!state.shouldPulse && rearAttention.dataset.severity !== severity) {
      rearAttention.classList.remove('is-active');
    }
    rearAttention.dataset.severity = severity;
    rearAttention.dataset.mode = 'rear';
    setText(rearAttentionKicker, 'PROXIMITY ALERT');
    setText(
      rearAttentionLabel,
      `${critical ? 'REAR ATTACK' : 'REAR PRESSURE'} · ${rivalName}`,
    );
    setText(rearAttentionGap, formatRaceInterval(state.gapMs, null));
    setText(
      rearAttentionDetail,
      `${trendLabel}  /  ${rivalName}  /  ${markerLabel}`,
    );
    rearAttention.hidden = false;
    scheduleRaceBattleLayout();
    if (state.shouldPulse) {
      rearAttention.classList.remove('is-active');
      void rearAttention.offsetWidth;
      rearAttention.classList.add('is-active');
    }
  }

  function showRearAttention(state) {
    if (!state?.active) return;
    notificationController.publish({
      id: 'rear-attention',
      group: NOTIFICATION_GROUPS.ATTENTION,
      priority: NOTIFICATION_PRIORITIES.SAFETY,
      persistent: true,
      replaceGroup: true,
      payload: { kind: 'rear-attention', state },
    });
  }

  function renderBlueFlag(state) {
    if (!rearAttention || !state?.active) {
      return;
    }
    const rivalName = state.driver || state.carId;
    const markerLabel = state.markerIndex === 0 ? 'LAP LINE' : `CP ${state.markerIndex}`;
    if (!state.shouldPulse && rearAttention.dataset.mode !== 'blue-flag') {
      rearAttention.classList.remove('is-active');
    }
    rearAttention.dataset.mode = 'blue-flag';
    rearAttention.dataset.severity = 'blue-flag';
    setText(rearAttentionKicker, 'RACE CONTROL');
    setText(rearAttentionLabel, `BLUE FLAG · ${rivalName}`);
    setText(rearAttentionGap, formatRaceInterval(state.gapMs, null));
    setText(rearAttentionDetail, `LET FASTER CAR PASS  /  ${rivalName}  /  ${markerLabel}`);
    rearAttention.hidden = false;
    scheduleRaceBattleLayout();
    if (state.shouldPulse) {
      rearAttention.classList.remove('is-active');
      void rearAttention.offsetWidth;
      rearAttention.classList.add('is-active');
    }
  }

  function showBlueFlag(state) {
    if (!state?.active) return;
    notificationController.publish({
      id: 'blue-flag',
      group: NOTIFICATION_GROUPS.ATTENTION,
      priority: NOTIFICATION_PRIORITIES.BLUE_FLAG,
      persistent: true,
      replaceGroup: true,
      payload: { kind: 'blue-flag', state },
    });
  }

  function clearRaceSummarySchedule(resetKeys = false) {
    if (raceSummaryTimer !== null) {
      window.clearTimeout(raceSummaryTimer);
      raceSummaryTimer = null;
    }
    scheduledRaceSummaryKey = '';
    if (resetKeys) {
      lastRaceGoalKey = '';
      lastRaceSummaryKey = '';
    }
  }

  function hideRaceMilestone(resetKey = false) {
    notificationController.clearGroup(NOTIFICATION_GROUPS.LAP);
    notificationController.clearGroup(NOTIFICATION_GROUPS.RESULT);
    if (resetKey) {
      lastRaceMilestoneKey = '';
      clearRaceSummarySchedule(true);
    }
  }

  function animateRaceMilestone() {
    if (!raceMilestone) {
      return;
    }
    raceMilestone.classList.remove('is-active');
    void raceMilestone.offsetWidth;
    raceMilestone.classList.add('is-active');
  }

  function formatRaceMilestoneTime(milliseconds) {
    const value = normalizeRaceNumber(milliseconds);
    if (value === null || value < 0) {
      return '--.---s';
    }
    const rounded = Math.round(value);
    if (rounded >= 60_000) {
      return formatRaceTime(rounded);
    }
    return `${(rounded / 1000).toFixed(3)}s`;
  }

  function formatRaceOrdinal(position) {
    const value = normalizeRaceNumber(position);
    if (value === null || value < 1) {
      return '--';
    }
    const integer = Math.floor(value);
    const mod100 = integer % 100;
    const suffix = mod100 >= 11 && mod100 <= 13
      ? 'th'
      : integer % 10 === 1
        ? 'st'
        : integer % 10 === 2
          ? 'nd'
          : integer % 10 === 3 ? 'rd' : 'th';
    return `${integer}${suffix}`;
  }

  function renderRaceLapMilestone(announcement) {
    if (!raceMilestone || !announcement) {
      return;
    }
    const result = announcement.isOverallBestUpdate || announcement.isOverallBest
      ? 'overall-best'
      : announcement.isPersonalBestUpdate || announcement.isBestLap ? 'personal-best' : 'normal';
    raceMilestone.dataset.kind = 'lap';
    raceMilestone.dataset.result = result;
    setText(raceMilestoneKicker, 'LAP COMPLETE');
    setText(raceMilestoneLabel, `LAP ${announcement.lap}`);
    setText(raceMilestoneValue, formatRaceMilestoneTime(announcement.lapTimeMs));
    setText(
      raceMilestoneDetail,
      result === 'overall-best'
        ? 'OVERALL BEST'
        : result === 'personal-best' ? 'PERSONAL BEST' : 'LAP TIME',
    );
    raceMilestone.hidden = false;
    animateRaceMilestone();
    scheduleRaceBattleLayout();
  }

  function showRaceLapMilestone(announcement) {
    if (!announcement) return;
    lastRaceMilestoneKey = announcement.key;
    notificationController.publish({
      id: `lap:${announcement.key}`,
      group: NOTIFICATION_GROUPS.LAP,
      priority: NOTIFICATION_PRIORITIES.LAP,
      durationMs: RACE_MILESTONE_LAP_MS,
      replaceGroup: true,
      payload: { kind: 'lap', announcement },
    });
  }

  function isRaceGoalState() {
    if (raceState.status) {
      return raceState.status === 'finished';
    }
    return raceState.phaseCode === 'finished';
  }

  function renderRaceGoalMilestone(payload) {
    if (!raceMilestone) return;
    raceMilestone.dataset.kind = 'goal';
    raceMilestone.dataset.result = 'normal';
    setText(raceMilestoneKicker, 'CHECKERED FLAG');
    setText(raceMilestoneLabel, 'GOAL!!!');
    setText(raceMilestoneValue, `POS ${formatRaceOrdinal(payload.position)}`);
    const lapLabel = payload.lap === null ? '' : `${Math.floor(payload.lap)} LAPS`;
    const timeLabel = payload.totalTimeMs === null ? '' : `TIME ${formatRaceTime(payload.totalTimeMs)}`;
    setText(raceMilestoneDetail, [lapLabel, timeLabel].filter(Boolean).join('  /  ') || 'RACE FINISHED');
    raceMilestone.hidden = false;
    animateRaceMilestone();
    scheduleRaceBattleLayout();
  }

  function showRaceGoalMilestone() {
    const key = `goal:${activeRaceRunId || 'race'}:${raceState.carId || RACE_CAR_ID || 'car'}`;
    if (lastRaceGoalKey === key) return;
    lastRaceGoalKey = key;
    lastRaceMilestoneKey = key;
    notificationController.clearGroup(NOTIFICATION_GROUPS.LAP);
    notificationController.publish({
      id: key,
      group: NOTIFICATION_GROUPS.RESULT,
      priority: NOTIFICATION_PRIORITIES.GOAL,
      durationMs: RACE_MILESTONE_GOAL_MS,
      replaceGroup: true,
      payload: {
        kind: 'goal',
        position: raceState.position,
        lap: raceState.lap,
        totalTimeMs: raceState.totalTimeMs,
      },
    });
  }

  function getRaceSummaryKey() {
    return `summary:${activeRaceRunId || 'race'}:${raceState.carId || RACE_CAR_ID || 'car'}`;
  }

  function buildCurrentRaceSummary() {
    return raceAnnouncer.buildRaceSummary({
      sessionType: raceState.sessionType,
      position: raceState.position,
      fieldSize: raceState.fieldSize,
      totalTimeMs: raceState.totalTimeMs,
      bestLapMs: raceState.bestLapMs,
      laps: raceState.laps,
    });
  }

  function renderRaceResultSummary(summary) {
    if (!raceMilestone || !raceResultSummary || !summary) return;
    raceMilestone.dataset.kind = 'summary';
    raceMilestone.dataset.result = 'normal';
    setText(
      raceResultPosition,
      `P${summary.position ?? '--'} / ${summary.fieldSize ?? '--'}`,
    );
    setText(raceResultTotalTime, formatRaceTime(summary.totalTimeMs));
    setText(raceResultBestLap, formatRaceTime(summary.bestLapMs));
    setText(raceResultAverageLap, formatRaceTime(summary.averageLapMs));
    setText(raceResultCompletedLaps, `${summary.completedLaps} LAPS COMPLETE`);
    raceResultSummary.hidden = false;
    raceMilestone.hidden = false;
    animateRaceMilestone();
    scheduleRaceBattleLayout();
  }

  function showRaceResultSummary(key) {
    const summary = buildCurrentRaceSummary();
    if (!summary || lastRaceSummaryKey === key) return;
    lastRaceSummaryKey = key;
    lastRaceMilestoneKey = key;
    notificationController.publish({
      id: key,
      group: NOTIFICATION_GROUPS.RESULT,
      priority: NOTIFICATION_PRIORITIES.GOAL,
      durationMs: RACE_SUMMARY_DISPLAY_MS,
      replaceGroup: true,
      payload: { kind: 'summary', summary },
    });
  }

  function scheduleRaceResultSummary() {
    const summary = buildCurrentRaceSummary();
    if (!summary) {
      clearRaceSummarySchedule(false);
      return;
    }
    const key = getRaceSummaryKey();
    if (lastRaceSummaryKey === key || scheduledRaceSummaryKey === key) return;
    clearRaceSummarySchedule(false);
    scheduledRaceSummaryKey = key;
    raceSummaryTimer = window.setTimeout(() => {
      raceSummaryTimer = null;
      scheduledRaceSummaryKey = '';
      if (!isRaceGoalState() || raceState.sessionType !== 'race' || getRaceSummaryKey() !== key) {
        return;
      }
      showRaceResultSummary(key);
    }, RACE_SUMMARY_DELAY_MS);
  }

  function renderRaceSafetyMilestone(payload) {
    if (!raceMilestone) return;
    raceMilestone.dataset.kind = payload.kind || 'safety';
    raceMilestone.dataset.result = 'normal';
    setText(raceMilestoneKicker, 'RACE CONTROL');
    setText(raceMilestoneLabel, payload.label || 'STOP');
    setText(raceMilestoneValue, payload.value || 'HOLD');
    setText(raceMilestoneDetail, payload.detail || 'RACE PAUSED');
    raceMilestone.hidden = false;
    animateRaceMilestone();
  }

  function syncRaceSafetyNotification() {
    let notification = null;
    if (raceState.flag === 'red') {
      notification = {
        id: 'race-red-flag',
        priority: NOTIFICATION_PRIORITIES.STOP,
        payload: {
          kind: 'red-flag', label: 'RED FLAG', value: 'STOP SAFELY', detail: 'RACE SUSPENDED',
        },
      };
    } else if (raceState.phaseCode === 'paused') {
      notification = {
        id: 'race-safety-stop',
        priority: NOTIFICATION_PRIORITIES.STOP,
        payload: { kind: 'safety', label: 'STOP', value: 'HOLD', detail: 'RACE PAUSED' },
      };
    } else if (raceState.flag === 'yellow') {
      notification = {
        id: 'race-yellow-flag',
        priority: NOTIFICATION_PRIORITIES.YELLOW_FLAG,
        payload: {
          kind: 'yellow-flag', label: 'YELLOW FLAG', value: 'CAUTION', detail: 'REDUCE SPEED',
        },
      };
    }
    if (notification) {
      if (activeRaceSafetyNotificationId === notification.id) return;
      notificationController.publish({
        id: notification.id,
        group: NOTIFICATION_GROUPS.SAFETY,
        priority: notification.priority,
        persistent: true,
        replaceGroup: true,
        payload: notification.payload,
      });
      activeRaceSafetyNotificationId = notification.id;
      return;
    }
    if (activeRaceSafetyNotificationId) {
      notificationController.clearGroup(NOTIFICATION_GROUPS.SAFETY);
      activeRaceSafetyNotificationId = '';
    }
  }

  function syncRaceDirectionNotification() {
    const isWrongWay = raceState.directionStatus === 'wrong_way';
    if (isWrongWay) {
      if (activeRaceDirectionNotificationId === 'vehicle-wrong-way') return;
      notificationController.publish({
        id: 'vehicle-wrong-way',
        group: NOTIFICATION_GROUPS.DIRECTION,
        priority: NOTIFICATION_PRIORITIES.WRONG_WAY,
        persistent: true,
        replaceGroup: true,
        payload: {
          kind: 'wrong-way', label: 'WRONG WAY', value: 'TURN AROUND', detail: 'RETURN TO RACE DIRECTION',
        },
      });
      activeRaceDirectionNotificationId = 'vehicle-wrong-way';
      return;
    }
    if (activeRaceDirectionNotificationId) {
      notificationController.clearGroup(NOTIFICATION_GROUPS.DIRECTION);
      activeRaceDirectionNotificationId = '';
    }
  }

  function syncRaceMilestone(previousAnnouncement, hadPreviousRaceState) {
    if (raceState.phaseCode === 'idle' || raceState.phaseCode === 'ready') {
      hideRaceMilestone(true);
      return;
    }
    if (isRaceGoalState()) {
      showRaceGoalMilestone();
      scheduleRaceResultSummary();
      return;
    }
    clearRaceSummarySchedule(false);
    const nextAnnouncement = getRaceLapAnnouncement();
    if (!nextAnnouncement || raceState.phaseCode !== 'green') {
      return;
    }
    if (!hadPreviousRaceState) {
      lastRaceMilestoneKey = nextAnnouncement.key;
      return;
    }
    if (previousAnnouncement?.key === nextAnnouncement.key) {
      return;
    }
    if (previousAnnouncement && previousAnnouncement.lap === nextAnnouncement.lap) {
      lastRaceMilestoneKey = nextAnnouncement.key;
      return;
    }
    if (nextAnnouncement.key === lastRaceMilestoneKey) {
      return;
    }
    showRaceLapMilestone(nextAnnouncement);
  }

  function evaluateRaceAttention() {
    if (isRaceGoalState() || raceState.sessionType === 'qualify') {
      hideRearAttention(false);
      rearAttentionTracker?.reset();
      blueFlagTracker?.reset();
      return;
    }
    const battle = getRaceBattle();
    if (RACE_BLUE_FLAG_ENABLED && blueFlagTracker) {
      const lapping = battle.self?.lappingCarBehindId
        ? raceState.rivals.find((rival) => rival.carId === battle.self.lappingCarBehindId) || null
        : null;
      const blueFlagState = blueFlagTracker.evaluate({
        raceRunId: activeRaceRunId,
        phaseCode: raceState.phaseCode,
        self: battle.self,
        lapping,
      });
      if (raceState.phaseCode === 'green' && blueFlagState?.active) {
        showBlueFlag(blueFlagState);
        return;
      }
    } else {
      blueFlagTracker?.reset();
    }

    if (!RACE_REAR_ATTENTION_ENABLED || !rearAttentionTracker) {
      hideRearAttention(false);
      rearAttentionTracker?.reset();
      return;
    }
    const state = rearAttentionTracker.evaluate({
      raceRunId: activeRaceRunId,
      phaseCode: raceState.phaseCode,
      self: battle.self,
      behind: battle.behind,
    });
    if (raceState.phaseCode !== 'green' || !state?.active) {
      hideRearAttention(false);
      return;
    }
    showRearAttention(state);
  }

  function normalizeRacePhaseCode(phase) {
    const value = String(phase || '').trim().toLowerCase();
    switch (value) {
      case 'standby':
        return 'idle';
      case 'running':
        return 'green';
      default:
        return value || 'idle';
    }
  }

  function updateRaceClockOffset(state) {
    if (Number.isFinite(state?.serverTimeMs)) {
      raceServerClockOffsetMs = Number(state.serverTimeMs) - Date.now();
    }
  }

  function normalizeRaceSequence(value) {
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 ? number : null;
  }

  function acceptRaceStateV2(state) {
    if (state?.type !== 'race_state' || state?.version !== 2) {
      return true;
    }
    const runId = typeof state.raceRunId === 'string' ? state.raceRunId.trim() : '';
    const sequence = normalizeRaceSequence(state.sequence);
    const serverTimeMs = normalizeRaceNumber(state.serverTimeMs);
    if (runId && acceptedRaceRunId && runId !== acceptedRaceRunId) {
      if (acceptedRaceRunIds.has(runId)) {
        return false;
      }
    } else if (!runId || runId === acceptedRaceRunId) {
      if (sequence !== null && acceptedRaceSequence !== null) {
        if (sequence < acceptedRaceSequence) {
          return false;
        }
        if (sequence === acceptedRaceSequence
          && (serverTimeMs === null || (acceptedRaceServerTimeMs !== null
            && serverTimeMs <= acceptedRaceServerTimeMs))) {
          return false;
        }
      } else if (serverTimeMs !== null && acceptedRaceServerTimeMs !== null
        && serverTimeMs <= acceptedRaceServerTimeMs) {
        return false;
      }
    }
    if (runId) {
      acceptedRaceRunIds.add(runId);
      acceptedRaceRunId = runId;
    }
    acceptedRaceSequence = sequence;
    acceptedRaceServerTimeMs = serverTimeMs;
    return true;
  }

  function getRaceDisplayNowMs() {
    return Date.now() + raceServerClockOffsetMs;
  }

  function getRaceCountdownSeconds() {
    if (Number.isFinite(raceState.startAtMs)) {
      return Math.ceil((Number(raceState.startAtMs) - getRaceDisplayNowMs()) / 1000);
    }
    return null;
  }

  function getRaceStartSignalState() {
    if (raceState.phaseCode === 'green') {
      const lightsOut = raceState.startSignalMode === 'lights_out';
      return {
        visible: raceStartSignalGreenUntil > performance.now(),
        mode: lightsOut ? 'off' : 'green',
        litCount: lightsOut ? 0 : RACE_START_SIGNAL_LIGHT_COUNT,
        startCue: true,
      };
    }
    if (raceState.phaseCode === 'ready') {
      return { visible: true, mode: 'ready', litCount: 0 };
    }
    if (raceState.phaseCode === 'countdown') {
      const remaining = getRaceCountdownSeconds();
      if (!Number.isFinite(remaining)) {
        return { visible: true, mode: 'red', litCount: 0 };
      }
      if (remaining <= 0) {
        return { visible: true, mode: 'red', litCount: RACE_START_SIGNAL_LIGHT_COUNT };
      }
      const litCount = remaining > RACE_START_SIGNAL_LIGHT_COUNT
        ? 0
        : RACE_START_SIGNAL_LIGHT_COUNT - Math.max(1, remaining) + 1;
      return {
        visible: true,
        mode: 'red',
        litCount: Math.max(0, Math.min(RACE_START_SIGNAL_LIGHT_COUNT, litCount)),
      };
    }
    return { visible: false, mode: 'off', litCount: 0 };
  }

  function renderRaceStartSignal() {
    if (!raceStartSignal) {
      return;
    }
    const signal = getRaceStartSignalState();
    raceStartSignal.dataset.mode = signal.mode;
    raceStartSignal.dataset.lit = String(signal.litCount);
    raceStartSignal.classList.toggle('race-start-signal-hidden', !signal.visible);
    raceStartSignalLights.forEach((light, index) => {
      light.classList.toggle('is-lit', index < signal.litCount);
    });
  }

  function getRaceSignalAudioContext() {
    const signalEnabled = RACE_SIGNAL_SOUND_ENABLED && RACE_SIGNAL_SOUND_VOLUME > 0;
    const radioEnabled = isRaceAnnouncementEnabled() && RACE_ANNOUNCE_VOLUME > 0;
    if (!signalEnabled && !radioEnabled) {
      return null;
    }
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextCtor) {
      recordEvent('race signal sound unavailable', 'no AudioContext');
      return null;
    }
    raceSignalAudioContext = raceSignalAudioContext || new AudioContextCtor();
    return raceSignalAudioContext;
  }

	function preloadRaceRadioCueSound(context) {
		if (raceRadioCueBuffer) {
			return Promise.resolve(raceRadioCueBuffer);
		}
		if (raceRadioCueBufferPromise) {
			return raceRadioCueBufferPromise;
		}
		if (!context || !raceRadioCueAsset?.href || typeof fetch !== 'function') {
			return Promise.resolve(null);
		}
		raceRadioCueBufferPromise = fetch(raceRadioCueAsset.href, { cache: 'force-cache' })
			.then((response) => {
				if (!response.ok) {
					throw new Error(`HTTP ${response.status}`);
				}
				return response.arrayBuffer();
			})
			.then((encoded) => context.decodeAudioData(encoded))
			.then((buffer) => {
				raceRadioCueBuffer = buffer;
				return buffer;
			})
			.catch((error) => {
				raceRadioCueBufferPromise = null;
				recordEvent('race audio cue preload failed', error.message || String(error));
				return null;
			});
		return raceRadioCueBufferPromise;
	}

	function preloadRaceSignalSounds(context) {
		if (raceSignalBuffers.red && raceSignalBuffers.start) {
			return Promise.resolve(raceSignalBuffers);
		}
		if (raceSignalBufferPromise) {
			return raceSignalBufferPromise;
		}
		if (raceSignalAssetLoadFailed || !context || typeof fetch !== 'function' ||
			!raceSignalRedAsset?.href || !raceSignalStartAsset?.href) {
			return Promise.resolve(null);
		}
		const assets = [
			['red', raceSignalRedAsset.href],
			['start', raceSignalStartAsset.href],
		];
		raceSignalBufferPromise = Promise.all(assets.map(async ([signal, href]) => {
			const response = await fetch(href, { cache: 'force-cache' });
			if (!response.ok) {
				throw new Error(`${signal}: HTTP ${response.status}`);
			}
			const encoded = await response.arrayBuffer();
			const buffer = await context.decodeAudioData(encoded);
			return [signal, buffer];
		}))
			.then((decodedAssets) => {
				for (const [signal, buffer] of decodedAssets) {
					raceSignalBuffers[signal] = buffer;
				}
				return raceSignalBuffers;
			})
			.catch((error) => {
				raceSignalAssetLoadFailed = true;
				raceSignalBufferPromise = null;
				recordEvent('race signal asset preload failed', error.message || String(error));
				return null;
			});
		return raceSignalBufferPromise;
	}

	function playRaceSignalAsset(context, signal) {
		const buffer = raceSignalBuffers[signal];
		if (!buffer || RACE_SIGNAL_SOUND_VOLUME <= 0) {
			preloadRaceSignalSounds(context);
			return false;
		}
		const source = context.createBufferSource();
		const gain = context.createGain();
		source.buffer = buffer;
		gain.gain.value = RACE_SIGNAL_SOUND_VOLUME;
		source.connect(gain);
		gain.connect(context.destination);
		source.start();
		return true;
	}

  function unlockRaceSignalSound() {
    if ((!RACE_SIGNAL_SOUND_ENABLED && !isRaceAnnouncementEnabled()) || raceSignalSoundUnlocked) {
      return;
    }
    const context = getRaceSignalAudioContext();
    if (!context) {
      return;
    }
		preloadRaceRadioCueSound(context);
		preloadRaceSignalSounds(context);
    context.resume?.()
      .then(() => {
        raceSignalSoundUnlocked = context.state === 'running';
        if (raceSignalSoundUnlocked) {
          syncRaceStartSignalSound();
        }
      })
      .catch((error) => {
        recordEvent('race signal sound unlock failed', error.message || String(error));
      });
  }

  function playRaceCountdownSignalSound() {
    const context = getRaceSignalAudioContext();
    if (!context || context.state !== 'running') {
      unlockRaceSignalSound();
      return false;
    }
    const assetPlayed = playRaceSignalAsset(context, 'red');
    const played = assetPlayed || raceAnnouncer.playSignal(context, 'red', RACE_SIGNAL_SOUND_VOLUME);
    if (played) recordEvent('race signal sound', assetPlayed ? 'red asset' : 'red fallback');
    return played;
  }

  function playRaceGreenSignalSound() {
    const context = getRaceSignalAudioContext();
    if (!context || context.state !== 'running') {
      unlockRaceSignalSound();
      return false;
    }
    const assetPlayed = playRaceSignalAsset(context, 'start');
    const played = assetPlayed || raceAnnouncer.playSignal(context, 'green', RACE_SIGNAL_SOUND_VOLUME);
    if (played) recordEvent('race signal sound', assetPlayed ? 'start asset 620 Hz' : 'green fallback');
    return played;
  }

  function syncRaceStartSignalSound(suppress = false) {
    if (!RACE_SIGNAL_SOUND_ENABLED) {
      return;
    }
    const signal = getRaceStartSignalState();
    let key = '';
    let play = null;
    if (signal.mode === 'red' && signal.litCount > 0) {
      key = `red:${raceState.startAtMs || 'unknown'}:${signal.litCount}`;
      play = playRaceCountdownSignalSound;
    } else if (signal.startCue && signal.visible) {
      key = `green:${activeRaceRunId || raceState.startAtMs || 'unknown'}`;
      play = playRaceGreenSignalSound;
    }
    if (!key) {
      return;
    }
    if (key === lastRaceSignalSoundKey) {
      return;
    }
    if (suppress) {
      lastRaceSignalSoundKey = key;
      return;
    }
    if (play()) lastRaceSignalSoundKey = key;
  }

  function getDisplayedRaceLap(lap, lapCount) {
    if (lap === null) {
      return '--';
    }
    const currentLap = Math.floor(lap) + 1;
    return String(lapCount === null ? currentLap : Math.min(currentLap, Math.floor(lapCount)));
  }

	function playRaceRadioCueSound() {
		const context = getRaceSignalAudioContext();
		if (!context || context.state !== 'running') {
			unlockRaceSignalSound();
			return false;
		}
		if (!raceRadioCueBuffer || RACE_RADIO_CUE_VOLUME <= 0) {
			preloadRaceRadioCueSound(context);
			recordEvent('race audio cue skipped', raceRadioCueBuffer ? 'muted' : 'not ready');
			return false;
		}
		const source = context.createBufferSource();
		const gain = context.createGain();
		source.buffer = raceRadioCueBuffer;
		gain.gain.value = Math.min(RACE_ANNOUNCE_VOLUME, RACE_RADIO_CUE_VOLUME);
		source.connect(gain);
		gain.connect(context.destination);
		source.start();
		recordEvent('race audio cue', 'queued');
		return true;
	}

  function classifyRaceBestTime(value, personalBest, overallBest) {
    if (!Number.isFinite(value) || value <= 0) {
      return '';
    }
    const rounded = Math.round(value);
    if (Number.isFinite(overallBest) && Math.round(overallBest) === rounded) {
      return 'is-overall-best';
    }
    if (Number.isFinite(personalBest) && Math.round(personalBest) === rounded) {
      return 'is-personal-best';
    }
    return '';
  }

  function applyRaceBestTimeClass(element, className) {
    element?.classList.toggle('is-personal-best', className === 'is-personal-best');
    element?.classList.toggle('is-overall-best', className === 'is-overall-best');
  }

  function renderRaceClock() {
    setText(raceCurrentLap, formatRaceTime(getDisplayedRaceTime(raceState.currentLapMs)));
    const elapsed = getDisplayedRaceTime(raceState.totalTimeMs, raceState.allTimeMode);
    const timed = raceState.timeLimitMs > 0;
    setText(document.getElementById('raceTotalTimeLabel'), timed ? 'TIME LEFT' : 'TOTAL TIME');
    setText(
      raceTotalTime,
      formatRaceTime(timed ? Math.max(0, raceState.timeLimitMs - (elapsed ?? 0)) : elapsed),
    );
    renderRaceStartSignal();
  }

  function renderRaceLapHistory() {
    if (!raceLapHistory) {
      return;
    }
    const entries = raceState.laps.slice(0, RACE_LAP_HISTORY_LIMIT);
    const signature = JSON.stringify([
      entries,
      raceState.bestLapMs,
      raceState.overallBestLapMs,
    ]);
    if (signature === renderedRaceLapHistorySignature) {
      return;
    }
    renderedRaceLapHistorySignature = signature;
    raceLapHistory.replaceChildren();
    if (entries.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'is-empty';
      empty.textContent = 'WAITING FOR RACE DATA';
      raceLapHistory.append(empty);
      return;
    }
    for (const entry of entries) {
      const item = document.createElement('li');
      const bestClass = entry.reference ? '' : classifyRaceBestTime(
        entry.timeMs,
        raceState.bestLapMs,
        raceState.overallBestLapMs,
      );
      if (bestClass) {
        item.classList.add(bestClass);
      }
      const label = document.createElement('span');
      label.textContent = `LAP ${entry.lap}${entry.reference ? ' 参考' : ''}`;
      const value = document.createElement('strong');
      value.textContent = formatRaceTime(entry.timeMs);
      item.append(label, value);
      raceLapHistory.append(item);
    }
  }

  function pilotInitials(value, fallback = '--') {
    const name = normalizePilotIdentityText(value, 128);
    if (!name) return fallback;
    const words = name.split(/\s+/).filter(Boolean);
    const characters = words.length > 1
      ? words.slice(0, 2).map((word) => Array.from(word)[0] || '')
      : Array.from(name).slice(0, 2);
    return characters.join('').toUpperCase() || fallback;
  }

  function setPilotPortraitLoadState(state) {
    if (!pilotPortrait || !pilotPortraitImage || !pilotPortraitInitials) return;
    pilotPortrait.dataset.loadState = state;
    const loaded = state === 'loaded';
    pilotPortraitImage.hidden = !loaded;
    pilotPortraitInitials.hidden = loaded;
  }

  function renderPilotPortrait(identity, displayName) {
    if (!pilotPortrait || !pilotPortraitImage || !pilotPortraitInitials) return;
    setText(pilotPortraitInitials, pilotInitials(displayName, '--'));
    pilotPortrait.setAttribute(
      'aria-label',
      identity?.photoUrl ? `${displayName} portrait` : `${displayName} initials`,
    );
    const photoUrl = identity?.photoUrl || '';
    if (!photoUrl) {
      if (pilotPortrait.dataset.src) pilotPortraitImage.removeAttribute('src');
      pilotPortrait.dataset.src = '';
      setPilotPortraitLoadState('fallback');
      return;
    }
    if (pilotPortrait.dataset.src === photoUrl) return;
    pilotPortrait.dataset.src = photoUrl;
    setPilotPortraitLoadState('loading');
    pilotPortraitImage.alt = `${displayName} portrait`;
    pilotPortraitImage.src = photoUrl;
  }

  function renderPilotIdentity() {
    if (!pilotIdentity) return;
    const identity = raceState.identity || {};
    const fallbackCarId = raceState.carId || RACE_CAR_ID || '';
    const fallbackVehicle = fallbackCarId || formatPublicDeviceId(
      lastTelemetryHostHint || getEndpointHostName(),
    );
    const displayName = identity.pilotName || 'UNASSIGNED';
    const displayNumber = identity.displayNumber || fallbackCarId || '--';
    const vehicleName = identity.carName || fallbackVehicle || 'FPV';
    const meta = [
      identity.pilotNo ? `PILOT ${identity.pilotNo}` : '',
      identity.teamName || '',
    ].filter(Boolean).join(' / ');
    const commentVisible = Boolean(identity.comment)
      && ['idle', 'ready', 'finished'].includes(raceState.phaseCode);

    pilotIdentity.dataset.state = identity.source || 'unassigned';
    pilotIdentity.style.setProperty('--pilot-accent', identity.color || '#67e9ff');
    setText(hostState, vehicleName);
    setText(pilotDisplayName, displayName);
    setText(pilotDisplayNumber, displayNumber);
    setText(pilotTeamName, meta);
    pilotTeamName.hidden = !meta;
    setText(pilotComment, identity.comment || '');
    pilotComment.hidden = !commentVisible;
    renderPilotPortrait(identity, displayName);
  }

  pilotPortraitImage?.addEventListener('load', () => {
    if (pilotPortrait?.dataset.src === pilotPortraitImage.src) {
      setPilotPortraitLoadState('loaded');
    }
  });
  pilotPortraitImage?.addEventListener('error', () => {
    if (pilotPortrait?.dataset.src === pilotPortraitImage.src) {
      setPilotPortraitLoadState('error');
    }
  });

  function renderRaceHud() {
    const lapCount = raceState.lapCount === null ? '--' : String(raceState.lapCount);
    const lap = getDisplayedRaceLap(raceState.lap, raceState.lapCount);
    const position = raceState.position === null ? '--' : String(raceState.position);
    const fieldSize = raceState.fieldSize === null ? '--' : String(raceState.fieldSize);
    renderPilotIdentity();
    setText(racePhase, raceState.phase);
    setText(raceLapCurrentNumber, lap);
    setText(raceLapTotalCount, lapCount);
    raceLapCount?.setAttribute('aria-label', `Lap ${lap} of ${lapCount}`);
    renderRaceClock();
    setText(raceLastLap, `${formatRaceTime(raceState.lastLapMs)}${raceState.lastLapReference ? ' 参考' : ''}`);
    setText(raceBestLap, formatRaceTime(raceState.bestLapMs));
    applyRaceBestTimeClass(raceBestLap, classifyRaceBestTime(
      raceState.bestLapMs,
      raceState.bestLapMs,
      raceState.overallBestLapMs,
    ));
    renderRacePosition(position, fieldSize);
    renderRaceBattle();
    renderRaceLapHistory();
  }

  function renderRacePosition(position, fieldSize) {
    if (!racePosition) return;
    if (!racePositionNumberNode) {
      racePositionNumberNode = document.createTextNode('');
      racePositionTotalNode = document.createElement('em');
      racePosition.replaceChildren(racePositionNumberNode, racePositionTotalNode);
    }
    const total = `/${fieldSize}`;
    if (racePositionNumberNode.nodeValue === position && racePositionTotalNode.textContent === total) return;
    racePositionNumberNode.nodeValue = position;
    setText(racePositionTotalNode, total);
    scheduleRaceBattleLayout();
  }

  function displayRacePhase(phase) {
    switch (String(phase || '').toLowerCase()) {
      case 'idle': return 'STANDBY';
      case 'ready': return 'READY';
      case 'countdown': return 'COUNTDOWN';
      case 'green': return 'RUNNING';
      case 'paused': return 'PAUSED';
      case 'finished': return 'FINISHED';
      default: return String(phase || 'STANDBY').toUpperCase().slice(0, 24);
    }
  }

  function normalizeRaceFlag(value) {
    const flag = String(value || '').trim().toLowerCase();
    return ['none', 'green', 'yellow', 'red', 'finish'].includes(flag) ? flag : 'none';
  }

  function normalizeRaceDirectionStatus(value) {
    const status = String(value || '').trim().toLowerCase();
    return ['normal', 'wrong_way', 'unknown'].includes(status) ? status : 'unknown';
  }

  function normalizeRaceStartSignalMode(value) {
    return value === 'lights_out' ? 'lights_out' : 'green';
  }

  function normalizePilotIdentityText(value, maximumLength) {
    if (typeof value !== 'string') return '';
    return value.trim().slice(0, maximumLength);
  }

  function normalizePilotPhotoUrl(value) {
    const source = normalizePilotIdentityText(value, 2048);
    if (!source) return '';
    try {
      const url = new URL(source);
      return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : '';
    } catch (_) {
      return '';
    }
  }

  function normalizePilotColor(value) {
    const color = normalizePilotIdentityText(value, 7);
    return /^#[0-9a-f]{6}$/i.test(color) ? color.toUpperCase() : '';
  }

  function normalizePilotIdentity(state, carId, standing) {
    const participants = Array.isArray(state?.roster?.participants)
      ? state.roster.participants
      : [];
    const participant = participants.find((item) => item?.carId === carId) || null;
    const legacyPilotName = normalizePilotIdentityText(standing?.driver, 128);
    return {
      source: participant ? 'roster' : legacyPilotName ? 'legacy' : 'fallback',
      carId,
      vehicleId: normalizePilotIdentityText(participant?.vehicleId, 128),
      sourceId: normalizePilotIdentityText(participant?.sourceId, 128),
      carName: normalizePilotIdentityText(participant?.carName, 128),
      displayNumber: normalizePilotIdentityText(participant?.displayNumber, 32),
      pilotId: normalizePilotIdentityText(participant?.pilotId, 128),
      pilotNo: normalizePilotIdentityText(participant?.pilotNo, 32),
      pilotName: normalizePilotIdentityText(participant?.pilotName, 128) || legacyPilotName,
      teamName: normalizePilotIdentityText(participant?.teamName, 128),
      photoUrl: normalizePilotPhotoUrl(participant?.photoUrl),
      comment: normalizePilotIdentityText(participant?.comment, 160),
      color: normalizePilotColor(participant?.color),
    };
  }

  function adaptRaceStateV2(state) {
    if (state?.type !== 'race_state' || state?.version !== 2
        || !Array.isArray(state.standings) || !Array.isArray(state.lapHistory)) {
      return null;
    }
    const carId = String(state.viewerCarId || RACE_CAR_ID || '').trim();
    const standing = carId ? state.standings.find((item) => item?.carId === carId) : null;
    const runId = typeof state.raceRunId === 'string' ? state.raceRunId : '';
    const isNewRun = Boolean(runId && runId !== activeRaceRunId);
    if (isNewRun) raceCourseMotionByCar.clear();
    if (runId) {
      activeRaceRunId = runId;
    }
    const lap = normalizeRaceNumber(standing?.lap);
    const lastLapMs = normalizeRaceNumber(standing?.lapTimeMs);
    const completedLaps = state.lapHistory
      .filter((entry) => entry?.carId === carId)
      .slice(0, RACE_LAP_HISTORY_LIMIT);
    receivedRaceLapHistory.clear();
    for (const entry of completedLaps) {
      const completedLap = normalizeRaceNumber(entry?.lap);
      const timeMs = normalizeRaceNumber(entry?.lapTimeMs);
      if (completedLap !== null && completedLap > 0 && timeMs !== null && timeMs > 0) {
        const achievement = entry?.achievement === 'personal_best' || entry?.achievement === 'overall_best'
          ? entry.achievement
          : '';
        receivedRaceLapHistory.set(completedLap, { timeMs, achievement: entry?.reference === true ? '' : achievement, reference: entry?.reference === true });
      }
    }
    const laps = Array.from(receivedRaceLapHistory, ([completedLap, entry]) => ({
      lap: completedLap,
      timeMs: entry.timeMs,
      achievement: entry.achievement,
      reference: entry.reference,
    })).sort((left, right) => right.lap - left.lap).slice(0, RACE_LAP_HISTORY_LIMIT);
    const overallBestLapCandidates = state.standings
      .map((entry) => normalizeRaceNumber(entry?.bestLapMs))
      .filter((value) => value !== null && value > 0);
    const phaseCode = normalizeRacePhaseCode(state.phase);
    const sectorStatus = sectorStatusTracker?.evaluate({
      raceRunId: runId,
      phaseCode,
      carId,
      standings: state.standings,
    }) || { sectors: [] };
    return {
      reset: isNewRun,
      phase: displayRacePhase(state.phase),
      phaseCode,
      flag: normalizeRaceFlag(state.flag),
      directionStatus: normalizeRaceDirectionStatus(standing?.directionStatus),
      startSignalMode: normalizeRaceStartSignalMode(state.startSignalMode),
      sessionType: String(state.raceInfo?.sessionType || '').trim().toLowerCase(),
      status: typeof standing?.status === 'string' ? standing.status.trim().toLowerCase() : '',
      carId,
      identity: normalizePilotIdentity(state, carId, standing),
      lap,
      lapCount: normalizeRaceNumber(state.raceInfo?.totalLaps),
      position: normalizeRaceNumber(standing?.position) || null,
      fieldSize: state.standings.length,
      totalTimeMs: normalizeRaceNumber(standing?.allTimeMs),
      timeLimitMs: normalizeRaceNumber(state.raceInfo?.timeLimitMs),
      allTimeMode: normalizeAllTimeMode(state.allTimeMode),
      currentLapMs: normalizeRaceNumber(standing?.currentLapMs),
      lastLapMs,
      lastLapReference: standing?.lapTimeReference === true,
      bestLapMs: normalizeRaceNumber(standing?.bestLapMs),
      overallBestLapMs: overallBestLapCandidates.length > 0
        ? Math.min(...overallBestLapCandidates)
        : null,
      startAtMs: normalizeRaceNumber(state.startAtMs),
      serverTimeMs: normalizeRaceNumber(state.serverTimeMs),
      clockRunning: state.phase === 'green' && standing?.status === 'racing',
      laps,
      rivals: normalizeRaceRivals(state.standings, state.lapHistory, state.allTimeMode) || [],
      sectors: sectorStatus.sectors,
    };
  }

  function supportsRaceAnnouncement() {
    return typeof window.speechSynthesis !== 'undefined' &&
      typeof window.SpeechSynthesisUtterance === 'function';
  }

	function setM5AudioDucking(level, rampMs) {
		m5AudioPlayer?.setOutputGain?.(level, rampMs);
	}

	function getRemoteRaceAudioTrack() {
		return remoteRaceAudio.srcObject?.getAudioTracks?.()[0] || null;
	}

	function ensureRemoteRaceAudioPlayback(reason = 'retry') {
		const track = getRemoteRaceAudioTrack();
		if (!track || track.readyState === 'ended') {
			return Promise.resolve(false);
		}
		if (!remoteRaceAudio.paused) {
			remoteRaceAudioPlaybackBlocked = '';
			return Promise.resolve(true);
		}
		if (remoteRaceAudioPlaybackPromise) {
			return remoteRaceAudioPlaybackPromise;
		}
		remoteRaceAudioPlaybackPromise = Promise.resolve(remoteRaceAudio.play())
			.then(() => {
				remoteRaceAudioPlaybackBlocked = '';
				recordEvent('race audio playback ready', reason);
				return true;
			})
			.catch((error) => {
				remoteRaceAudioPlaybackBlocked = error.message || String(error);
				recordEvent('race audio play blocked', remoteRaceAudioPlaybackBlocked);
				return false;
			})
			.finally(() => {
				remoteRaceAudioPlaybackPromise = null;
			});
		return remoteRaceAudioPlaybackPromise;
	}

	function unlockRemoteRaceAudioPlayback() {
		ensureRemoteRaceAudioPlayback('user gesture');
	}

	function getRaceAudioMode() {
		if (isRaceAnnouncementEnabled() && browserKokoroState === 'ready' &&
			browserKokoroWarmupState === 'ready' && !browserKokoroFailure &&
			remoteRaceAudioModes.has(browserKokoro?.MODE)) {
			return browserKokoro.MODE;
		}
		return 'remote';
	}

	function stopBrowserKokoroPlayback(releaseMs = 250) {
		const source = browserKokoroActiveSource;
		const eventId = browserKokoroActiveEventId;
		browserKokoroActiveSource = null;
		browserKokoroActiveEventId = '';
		if (source) {
			source.onended = null;
			try {
				source.stop();
			} catch (_) {
				// The source may already have ended.
			}
		}
		if (eventId) {
			const state = remoteRaceAudioTracker.finish(eventId);
			if (state.idle) setM5AudioDucking(1, releaseMs);
		}
	}

	function fallbackBrowserKokoroPrompt(prompt, error) {
		browserKokoroFailure = error?.message || String(error || 'browser Kokoro failed');
		browserKokoroClient?.shutdown();
		browserKokoroClient = null;
		browserKokoroState = 'failed';
		browserKokoroWarmupState = 'failed';
		sendRaceAudioPreference();
		const state = remoteRaceAudioTracker.finish(prompt?.promptId);
		if (state.idle) setM5AudioDucking(1, prompt?.ducking?.releaseMs || 250);
		const fallbackText = prompt?.fallbackText?.[raceAnnounceLanguage]
			|| prompt?.fallbackText?.['en-US'];
		if (fallbackText && state.idle && (prompt?.kind !== 'time_remaining' ||
			remainingTimeTracker.isCurrent(prompt.remainingTime))) speakRaceLapAnnouncement({ text: fallbackText });
		recordEvent('browser Kokoro fallback', browserKokoroFailure);
	}

	async function playBrowserKokoroAudio(prompt, generated) {
		if (prompt.kind === 'time_remaining' && !remainingTimeTracker.isCurrent(prompt.remainingTime)) {
			const state = remoteRaceAudioTracker.finish(prompt.promptId);
			if (state.idle) setM5AudioDucking(1, 250);
			return;
		}
		const context = getRaceSignalAudioContext();
		if (!context) throw new Error('AudioContext is unavailable');
		await context.resume?.();
		if (context.state !== 'running') throw new Error(`AudioContext is ${context.state}`);
		const samples = generated.samples instanceof ArrayBuffer
			? new Float32Array(generated.samples)
			: generated.samples instanceof Float32Array ? generated.samples : null;
		const sampleRate = Number(generated.sampleRate);
		if (!samples?.length || !Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 96000) {
			throw new Error('Browser Kokoro returned invalid PCM audio');
		}
		stopBrowserKokoroPlayback(0);
		if (supportsRaceAnnouncement()) window.speechSynthesis.cancel();
		const buffer = context.createBuffer(1, samples.length, sampleRate);
		buffer.copyToChannel(samples, 0);
		const source = context.createBufferSource();
		const gain = context.createGain();
		source.buffer = buffer;
		gain.gain.value = RACE_ANNOUNCE_VOLUME;
		source.connect(gain);
		gain.connect(context.destination);
		browserKokoroActiveSource = source;
		browserKokoroActiveEventId = prompt.promptId;
		remoteRaceAudioTracker.play(prompt.promptId);
		setM5AudioDucking(Number(prompt.ducking?.m5AudioGain) || 0.4, prompt.ducking?.attackMs || 80);
		source.onended = () => {
			if (browserKokoroActiveSource !== source) return;
			browserKokoroActiveSource = null;
			browserKokoroActiveEventId = '';
			const state = remoteRaceAudioTracker.finish(prompt.promptId);
			if (state.idle) setM5AudioDucking(1, prompt.ducking?.releaseMs || 250);
		};
		source.start();
		recordEvent('browser Kokoro playing', `${prompt.language} ${generated.generationMs}ms`);
	}

	function isBrowserKokoroWarmupPhase() {
		return raceState.phaseCode === 'idle' || raceState.phaseCode === 'ready';
	}

	function warmupBrowserKokoroRuntime(reason = 'ready') {
		if (!browserKokoroClient || browserKokoroState !== 'ready' ||
			browserKokoroWarmupState === 'ready') {
			return Promise.resolve(browserKokoroWarmupState === 'ready');
		}
		if (!isBrowserKokoroWarmupPhase()) {
			const phase = raceState.phaseCode || 'unknown';
			if (browserKokoroWarmupDeferredPhase !== phase) {
				browserKokoroWarmupDeferredPhase = phase;
				recordEvent('browser Kokoro warm-up deferred', phase);
			}
			return Promise.resolve(false);
		}
		browserKokoroWarmupDeferredPhase = '';
		const voice = raceAnnounceLanguage === 'ja-JP' ? 'jf_alpha' : 'am_michael';
		browserKokoroWarmupReason = reason;
		return browserKokoroClient.warmup({ voice })
			.then(() => true)
			.catch((error) => {
				browserKokoroFailure = error.message || String(error);
				browserKokoroClient?.shutdown();
				browserKokoroClient = null;
				browserKokoroState = 'failed';
				browserKokoroWarmupState = 'failed';
				browserKokoroWarmupReason = '';
				sendRaceAudioPreference();
				recordEvent('browser Kokoro warm-up failed', browserKokoroFailure);
				return false;
			});
	}

	function ensureBrowserKokoroRuntime(options = {}) {
		if (!isRaceAnnouncementEnabled() || browserKokoroFailure ||
			!remoteRaceAudioModes.has(browserKokoro?.MODE) ||
			!browserKokoro?.isSupported?.(window)) {
			return Promise.resolve(false);
		}
		if (!browserKokoroClient) {
			browserKokoroClient = browserKokoro.createClient({
				environment: window,
				workerUrl: './browser-kokoro-worker.mjs',
				onState: (snapshot, detail) => {
					browserKokoroState = snapshot.state;
					browserKokoroWarmupState = snapshot.warmupState || 'idle';
					if (detail.warmup && browserKokoroWarmupState === 'ready') {
						recordEvent('browser Kokoro warm-up ready', `${detail.warmupMs || 0}ms ${browserKokoroWarmupReason || 'load'}`);
						browserKokoroWarmupReason = '';
						sendRaceAudioPreference();
					} else if (detail.warmupStarted) {
						recordEvent('browser Kokoro warm-up start', browserKokoroWarmupReason || 'load');
					} else if (snapshot.state === 'ready') {
						recordEvent('browser Kokoro ready', `${detail.loadMs || 0}ms`);
					}
				},
				onAudio: (prompt, generated) => {
					playBrowserKokoroAudio(prompt, generated)
						.catch((error) => fallbackBrowserKokoroPrompt(prompt, error));
				},
				onError: fallbackBrowserKokoroPrompt,
				onDropped: (prompt, reason) => {
					const state = remoteRaceAudioTracker.finish(prompt.promptId);
					if (state.idle) setM5AudioDucking(1, prompt.ducking?.releaseMs || 250);
					recordEvent('browser Kokoro dropped', `${prompt.promptId} ${reason}`);
				},
			});
		}
		return browserKokoroClient.load()
			.then(() => warmupBrowserKokoroRuntime(options.reason || 'load'))
			.catch((error) => {
				browserKokoroFailure = error.message || String(error);
				browserKokoroState = 'failed';
				browserKokoroWarmupState = 'failed';
				sendRaceAudioPreference();
				recordEvent('browser Kokoro unavailable', browserKokoroFailure);
				return false;
			});
	}

	function handleRemoteRaceAudioMessage(message) {
		const payload = raceAnnouncer.parseRemoteMessage(message);
		if (!payload) return false;
		if (payload.type === 'race_audio_capabilities') {
			remoteRaceAudioEnabled = payload.state === 'enabled';
			remoteRaceAudioModes = new Set(Array.isArray(payload.modes) ? payload.modes : ['remote']);
			ensureBrowserKokoroRuntime({ reason: 'capabilities' })
				.then(() => sendRaceAudioPreference());
			recordEvent('race audio capabilities', `${payload.state || 'unknown'} ${payload.language || ''}`.trim());
			return true;
		}
		if (payload.kind === 'time_remaining' && !remainingTimeTracker.isCurrent(payload.remainingTime)) {
			const state = remoteRaceAudioTracker.finish(payload.eventId);
			if (state.idle) setM5AudioDucking(1, 250);
			return true;
		}
		if (payload.state === 'queued' || payload.state === 'ready') {
			remoteRaceAudioEnabled = true;
			const state = remoteRaceAudioTracker.queue(payload.eventId);
			if (payload.state === 'queued' && state.wasIdle) playRaceRadioCueSound();
			return true;
		}
		if (payload.state === 'prompt') {
			remoteRaceAudioEnabled = true;
			remoteRaceAudioTracker.queue(payload.eventId);
			const prompt = {
				...payload.prompt,
				promptId: payload.eventId,
				kind: payload.kind,
				remainingTime: payload.remainingTime,
				priority: Number(payload.priority) || 0,
				fallbackText: payload.fallbackText,
				ducking: payload.ducking,
			};
			try {
				if (getRaceAudioMode() !== browserKokoro?.MODE || !browserKokoroClient) {
					throw new Error('Browser Kokoro runtime is not ready');
				}
				browserKokoroClient.enqueue(prompt);
			} catch (error) {
				fallbackBrowserKokoroPrompt(prompt, error);
			}
			return true;
		}
		if (payload.state === 'playing') {
			stopRaceAnnouncement();
			remoteRaceAudioTracker.play(payload.eventId);
			setM5AudioDucking(Number(payload.ducking?.m5AudioGain) || 0.4, payload.ducking?.attackMs || 80);
			ensureRemoteRaceAudioPlayback('playing event');
			recordEvent('race audio playing', `${payload.kind || 'event'} ${payload.language || ''}`.trim());
			return true;
		}
		if (payload.state === 'ended') {
			const state = remoteRaceAudioTracker.finish(payload.eventId);
			if (state.idle) {
				setM5AudioDucking(1, payload.ducking?.releaseMs || 250);
			}
			return true;
		}
		if (payload.state === 'failed') {
			const state = remoteRaceAudioTracker.finish(payload.eventId);
			if (state.idle) setM5AudioDucking(1, payload.ducking?.releaseMs || 250);
			const fallbackText = payload.fallbackText?.[raceAnnounceLanguage]
				|| payload.fallbackText?.['en-US'];
			if (fallbackText && state.idle) speakRaceLapAnnouncement({ text: fallbackText });
			recordEvent('race audio fallback', payload.error || 'remote failed');
			return true;
		}
		return true;
	}

	function isRaceAnnouncementEnabled() {
		return RACE_ANNOUNCE_ENABLED && raceAnnounceLanguage !== 'off';
	}

	function sendRaceAudioPreference() {
		if (raceAudioChannel?.readyState !== 'open') return false;
		raceAudioChannel.send(raceAnnouncer.buildRemotePreference(raceAnnounceLanguage, getRaceAudioMode()));
		return true;
	}

  function requestPilotCallout() {
    if (raceState.sessionType === 'qualify' || raceState.flag === 'yellow' || raceState.flag === 'red' ||
        raceState.directionStatus === 'wrong_way') {
      pilotCalloutPlanner.clear(activeRaceRunId);
      return false;
    }
    const battle = getRaceBattle();
    const lappingGapMs = normalizeRaceNumber(battle.self?.lappingGapMs);
    const suppressGapBehind = RACE_BLUE_FLAG_ENABLED &&
      typeof battle.self?.lappingCarBehindId === 'string' &&
      battle.self.lappingCarBehindId.trim() !== '' &&
      lappingGapMs !== null && lappingGapMs > 0 && lappingGapMs <= RACE_BLUE_FLAG_RELEASE_GAP_MS;
    const callout = pilotCalloutPlanner.evaluate({
      raceRunId: activeRaceRunId,
      phaseCode: raceState.phaseCode,
      battle,
      suppressGapBehind,
    });
    if (!callout || !isRaceAnnouncementEnabled() || !remoteRaceAudioEnabled ||
        raceAudioChannel?.readyState !== 'open') {
      return false;
    }
    try {
      raceAudioChannel.send(raceAnnouncer.buildRemoteCalloutRequest(callout));
      recordEvent('race audio callout requested',
        `${callout.kind} car=${callout.carNumber} gap=${callout.gapMs} reason=${callout.reason}`);
      return true;
    } catch (error) {
      recordEvent('race audio callout rejected', error.message || String(error));
      return false;
    }
  }

	function setRaceAnnouncementLanguage(value, persist = true) {
		const nextLanguage = raceAnnouncer.normalizeRemoteLanguage(value, RACE_ANNOUNCE_ENABLED);
		if (persist) {
			try {
				window.localStorage?.setItem(RACE_ANNOUNCE_LANGUAGE_STORAGE_KEY, nextLanguage);
			} catch (_) {
				// Private browsing may reject persistent storage; the current selection still applies.
			}
		}
		raceAnnounceLanguage = nextLanguage;
		if (raceAnnounceLanguageSelect) raceAnnounceLanguageSelect.value = nextLanguage;
		stopRaceAnnouncement();
		selectedRaceAnnouncementVoiceName = '';
		if (isRaceAnnouncementEnabled()) prepareRaceAnnouncement();
		ensureBrowserKokoroRuntime({ reason: 'language' });
		sendRaceAudioPreference();
		recordEvent('race audio preference', nextLanguage);
	}

  function prepareRaceAnnouncement() {
    if (!isRaceAnnouncementEnabled() || !supportsRaceAnnouncement()) {
      return false;
    }
    try {
      const voice = raceAnnouncer.selectPreferredVoice(window.speechSynthesis.getVoices(), {
        language: raceAnnounceLanguage,
        preferredName: RACE_ANNOUNCE_VOICE,
      });
      selectedRaceAnnouncementVoiceName = voice?.name || '';
      return true;
    } catch (error) {
      recordEvent('race announce unavailable', error.message || String(error));
      return false;
    }
  }

  function stopRaceAnnouncement() {
		browserKokoroClient?.clear?.();
		stopBrowserKokoroPlayback();
		if (supportsRaceAnnouncement()) window.speechSynthesis.cancel();
  }

  function getRaceLapAnnouncement() {
    const latestLap = raceState.laps[0] || null;
    const lapTimeMs = normalizeRaceNumber(latestLap?.timeMs) ?? normalizeRaceNumber(raceState.lastLapMs);
    const lap = normalizeRaceNumber(latestLap?.lap) ?? normalizeRaceNumber(raceState.lap);
    if (lap === null || lap < 1 || lapTimeMs === null || lapTimeMs <= 0) {
      return null;
    }
    const roundedLapTimeMs = Math.round(lapTimeMs);
    const bestLapMs = normalizeRaceNumber(raceState.bestLapMs);
    const overallBestLapMs = normalizeRaceNumber(raceState.overallBestLapMs);
    const isFinalLap = raceState.sessionType === 'race' && raceState.lapCount !== null &&
      raceState.lapCount > 1 && Math.floor(lap) === Math.floor(raceState.lapCount) - 1;
    const announcement = raceAnnouncer.buildLapAnnouncement({
      lap,
      lapTimeMs: roundedLapTimeMs,
      bestLapMs,
      overallBestLapMs,
      achievement: latestLap?.achievement,
      reference: latestLap?.reference === true || raceState.lastLapReference === true,
      position: raceState.position,
      language: raceAnnounceLanguage,
      finalLap: isFinalLap,
    });
    if (!announcement) return null;
    return {
      ...announcement,
      key: `${activeRaceRunId || 'race'}:${Math.floor(lap)}:${roundedLapTimeMs}`,
    };
  }

  function speakRaceLapAnnouncement(announcement) {
    if (!isRaceAnnouncementEnabled() || !announcement) {
      return false;
    }
    if (!prepareRaceAnnouncement()) {
      recordEvent('race announce unavailable', 'SpeechSynthesis');
      return false;
    }
    try {
      const utterance = new window.SpeechSynthesisUtterance(announcement.text);
      utterance.lang = raceAnnounceLanguage;
      utterance.rate = RACE_ANNOUNCE_RATE;
      utterance.volume = RACE_ANNOUNCE_VOLUME;
      const voice = raceAnnouncer.selectPreferredVoice(window.speechSynthesis.getVoices(), {
        language: raceAnnounceLanguage,
        preferredName: RACE_ANNOUNCE_VOICE,
      });
      selectedRaceAnnouncementVoiceName = voice?.name || '';
      if (voice) {
        utterance.voice = voice;
      } else if (RACE_ANNOUNCE_VOICE) {
        recordEvent('race announce voice unavailable', RACE_ANNOUNCE_VOICE);
      }
      utterance.onerror = (event) => {
        if (event.error !== 'canceled' && event.error !== 'interrupted') {
          recordEvent('race announce failed', event.error || 'unknown');
        }
      };
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
      recordEvent('race announce', announcement.text);
      return true;
    } catch (error) {
      recordEvent('race announce failed', error.message || String(error));
      return false;
    }
  }

  function announceRaceSafetyIfChanged(previousFlag, previousDirectionStatus, hadPreviousRaceState) {
    if (!hadPreviousRaceState || remoteRaceAudioEnabled || !isRaceAnnouncementEnabled()) {
      return false;
    }
    const previousWrongWayActive = previousDirectionStatus === 'wrong_way' && previousFlag !== 'red';
    const wrongWayActive = raceState.directionStatus === 'wrong_way' && raceState.flag !== 'red';
    let kind = '';
    if (raceState.flag === 'red' && previousFlag !== 'red') {
      kind = 'red_flag';
    } else if (wrongWayActive && !previousWrongWayActive) {
      kind = 'wrong_way';
    } else if (raceState.flag === 'yellow' && previousFlag !== 'yellow') {
      kind = 'yellow_flag';
    }
    const announcement = raceAnnouncer.buildSafetyAnnouncement(kind, raceAnnounceLanguage);
    return announcement ? speakRaceLapAnnouncement(announcement) : false;
  }

  function getRaceQualifyingAnnouncement() {
    const self = raceState.rivals.find(row => row.carId === raceState.carId);
    return raceAnnouncer.buildQualifyingAnnouncement({
      sessionType: raceState.sessionType,
      position: self?.position,
      bestLapMs: self?.bestLapMs,
      bestLapGapToAheadMs: self?.bestLapGapToAheadMs,
      language: raceAnnounceLanguage,
    });
  }

  function announceRaceLapIfChanged(previousAnnouncement, hadPreviousRaceState, qualifyingUpdate, remainingUpdate) {
    if (raceState.phaseCode === 'idle' || raceState.phaseCode === 'ready') {
      lastRaceLapAnnouncementKey = '';
      stopRaceAnnouncement();
      return;
    }
    const nextAnnouncement = getRaceLapAnnouncement();
    if (!nextAnnouncement) {
      return;
    }
    if (!hadPreviousRaceState) {
      lastRaceLapAnnouncementKey = nextAnnouncement.key;
      return;
    }
    if (raceState.flag === 'yellow' || raceState.flag === 'red' ||
        raceState.directionStatus === 'wrong_way') {
      lastRaceLapAnnouncementKey = nextAnnouncement.key;
      return;
    }
    if (previousAnnouncement?.key === nextAnnouncement.key) {
      return;
    }
    if (previousAnnouncement && previousAnnouncement.lap === nextAnnouncement.lap) {
      lastRaceLapAnnouncementKey = nextAnnouncement.key;
      return;
    }
    if (raceState.phaseCode !== 'green' && raceState.phaseCode !== 'finished') {
      return;
    }
    if (nextAnnouncement.key === lastRaceLapAnnouncementKey) {
      return;
    }
    lastRaceLapAnnouncementKey = nextAnnouncement.key;
		if (remoteRaceAudioEnabled) {
			return;
		}
    const parts = [remainingUpdate?.text, nextAnnouncement.text, qualifyingUpdate?.text].filter(Boolean);
    const text = parts.map((part, index) => index === parts.length - 1 ? part :
      part.replace(/[.。]+$/, '') + (raceAnnounceLanguage === 'ja-JP' ? '。' : '. ')).join('');
    return speakRaceLapAnnouncement({ ...nextAnnouncement, text });
  }

  function setRaceState(nextState) {
    if (!nextState || typeof nextState !== 'object') {
      return false;
    }
    if (!acceptRaceStateV2(nextState)) {
      return true;
    }
    const remainingUpdate = remainingTimeTracker.observe(nextState, RACE_CAR_ID, raceAnnounceLanguage);
    const hadPreviousRaceState = raceState.sampledAt > 0;
    const previousAnnouncement = getRaceLapAnnouncement();
    const previousQualifying = getRaceQualifyingAnnouncement();
    const previousSessionType = raceState.sessionType;
    const previousFlag = raceState.flag;
    const previousDirectionStatus = raceState.directionStatus;
    updateRaceClockOffset(nextState);
    const v2State = adaptRaceStateV2(nextState);
    if (v2State !== null) {
      nextState = v2State;
    }
    const previousPhaseCode = raceState.phaseCode;
    if (nextState.reset === true) {
      notificationController.clearAll();
      pitStopwatchState = null;
      raceState.phase = 'STANDBY';
      raceState.phaseCode = 'idle';
      raceState.flag = 'none';
      raceState.directionStatus = 'unknown';
      raceState.startSignalMode = 'green';
      raceState.sessionType = '';
      raceState.timeLimitMs = null;
      raceState.status = '';
      raceState.carId = '';
      raceState.identity = null;
      raceState.lap = null;
      raceState.lapCount = null;
      raceState.position = null;
      raceState.fieldSize = null;
      raceState.totalTimeMs = null;
      raceState.allTimeMode = 'elapsed';
      raceState.currentLapMs = null;
      raceState.lastLapMs = null;
      raceState.lastLapReference = false;
      raceState.bestLapMs = null;
      raceState.overallBestLapMs = null;
      raceState.startAtMs = null;
      raceState.serverTimeMs = null;
      raceState.laps = [];
      raceState.rivals = [];
      raceState.sectors = [];
      raceState.clockRunning = false;
      activeRaceSafetyNotificationId = '';
      activeRaceDirectionNotificationId = '';
      renderedRaceLapHistorySignature = '';
      hideRearAttention(true);
      raceStartSignalGreenUntil = 0;
      lastRaceLapAnnouncementKey = '';
      lastRaceSignalSoundKey = '';
      pilotCalloutPlanner.clear(activeRaceRunId);
      stopRaceAnnouncement();
      hideRaceMilestone(true);
    }
    if (typeof nextState.phase === 'string' && nextState.phase.trim()) {
      raceState.phase = nextState.phase.trim().toUpperCase().slice(0, 24);
      raceState.phaseCode = normalizeRacePhaseCode(nextState.phase);
    }
    if (typeof nextState.phaseCode === 'string' && nextState.phaseCode.trim()) {
      raceState.phaseCode = normalizeRacePhaseCode(nextState.phaseCode);
    }
    if (Object.prototype.hasOwnProperty.call(nextState, 'flag')) {
      raceState.flag = normalizeRaceFlag(nextState.flag);
    }
    if (Object.prototype.hasOwnProperty.call(nextState, 'directionStatus')) {
      raceState.directionStatus = normalizeRaceDirectionStatus(nextState.directionStatus);
    }
    if (Object.prototype.hasOwnProperty.call(nextState, 'startSignalMode')) {
      raceState.startSignalMode = normalizeRaceStartSignalMode(nextState.startSignalMode);
    }
    if (Object.prototype.hasOwnProperty.call(nextState, 'sessionType')) {
      raceState.sessionType = String(nextState.sessionType || '').trim().toLowerCase();
    }
    if (typeof nextState.carId === 'string') {
      raceState.carId = nextState.carId.trim();
    }
    if (Object.prototype.hasOwnProperty.call(nextState, 'identity')) {
      raceState.identity = nextState.identity && typeof nextState.identity === 'object'
        ? nextState.identity
        : null;
    }
    if (Object.prototype.hasOwnProperty.call(nextState, 'status')) {
      raceState.status = typeof nextState.status === 'string'
        ? nextState.status.trim().toLowerCase()
        : '';
    }
    raceState.clockRunning = Object.prototype.hasOwnProperty.call(nextState, 'clockRunning')
      ? nextState.clockRunning === true
      : raceState.phase === 'RUNNING';
    if (Object.prototype.hasOwnProperty.call(nextState, 'allTimeMode')) {
      raceState.allTimeMode = normalizeAllTimeMode(nextState.allTimeMode);
    }
    for (const field of ['lap', 'lapCount', 'position', 'fieldSize', 'totalTimeMs', 'timeLimitMs',
      'currentLapMs', 'lastLapMs', 'bestLapMs', 'overallBestLapMs', 'startAtMs', 'serverTimeMs']) {
      if (Object.prototype.hasOwnProperty.call(nextState, field)) {
        raceState[field] = nextState[field] === null ? null : normalizeRaceNumber(nextState[field]);
      }
    }
    if (previousPhaseCode !== 'green' && raceState.phaseCode === 'green') {
      raceStartSignalGreenUntil = performance.now() + Math.max(0, RACE_START_SIGNAL_GREEN_MS);
    } else if (raceState.phaseCode !== 'green') {
      raceStartSignalGreenUntil = 0;
    }
    if (Object.prototype.hasOwnProperty.call(nextState, 'lastLapReference')) raceState.lastLapReference = nextState.lastLapReference === true;
    if (Object.prototype.hasOwnProperty.call(nextState, 'laps')) {
      const laps = normalizeRaceLaps(nextState.laps);
      if (laps !== null) {
        raceState.laps = laps;
      }
    }
    if (Object.prototype.hasOwnProperty.call(nextState, 'rivals')) {
      const rivals = normalizeRaceRivals(nextState.rivals, [], raceState.allTimeMode);
      if (rivals !== null) {
        raceState.rivals = rivals;
      }
    }
    if (Object.prototype.hasOwnProperty.call(nextState, 'sectors')) {
      raceState.sectors = Array.isArray(nextState.sectors) ? nextState.sectors : [];
    }
    raceState.sampledAt = performance.now();
		warmupBrowserKokoroRuntime('race phase');
    syncRaceSafetyNotification();
    syncRaceDirectionNotification();
    evaluateRaceAttention();
    renderRaceHud();
    syncRaceMilestone(previousAnnouncement, hadPreviousRaceState && nextState.reset !== true);
    syncRaceStartSignalSound(!hadPreviousRaceState || nextState.reset === true);
    const nextQualifying = getRaceQualifyingAnnouncement();
    const qualifyingUpdate = hadPreviousRaceState && nextState.reset !== true &&
      previousSessionType === 'qualify' &&
      previousPhaseCode === 'green' && raceState.phaseCode === 'green' &&
      raceState.status === 'racing' && raceState.flag !== 'yellow' && raceState.flag !== 'red' &&
      raceState.directionStatus !== 'wrong_way' && nextQualifying &&
      nextQualifying.key !== previousQualifying?.key ? nextQualifying : null;
    const lapSpoken = announceRaceLapIfChanged(previousAnnouncement, hadPreviousRaceState && nextState.reset !== true, qualifyingUpdate, remainingUpdate);
    if ((qualifyingUpdate || remainingUpdate) && !lapSpoken && !remoteRaceAudioEnabled) {
      speakRaceLapAnnouncement({text: [remainingUpdate?.text, qualifyingUpdate?.text].filter(Boolean)
        .join(raceAnnounceLanguage === 'ja-JP' ? '' : ' ')});
    }
    announceRaceSafetyIfChanged(
      previousFlag,
      previousDirectionStatus,
      hadPreviousRaceState && nextState.reset !== true,
    );
    requestPilotCallout();
    return true;
  }

  function createRaceBattleDemoState(
    behindGapMs = 1250,
    markerIndex = 1,
    markerRaceMs = 24_000,
    blueFlag = false,
  ) {
    const rivals = blueFlag
      ? [
        {
          carId: 'FPV-01', driver: 'AYA', position: 1, lap: 4, status: 'racing',
          lastMarkerIndex: markerIndex, lastMarkerRaceMs: markerRaceMs,
        },
        { carId: 'FPV-03', driver: 'RIN', position: 2, lap: 3, status: 'racing', lapDeltaToAhead: 1 },
        {
          carId: 'FPV-02', driver: 'MOMO', position: 3, lap: 3, status: 'racing',
          intervalToAheadMs: 840, lappingCarBehindId: 'FPV-01', lappingGapMs: 2400,
        },
        {
          carId: 'FPV-04', driver: 'KAI', position: 4, lap: 3, status: 'racing',
          intervalToAheadMs: behindGapMs, lastMarkerIndex: markerIndex, lastMarkerRaceMs: markerRaceMs,
        },
      ]
      : [
        { carId: 'FPV-01', driver: 'AYA', position: 1, lap: 3, status: 'racing' },
        {
          carId: 'FPV-02', driver: 'MOMO', position: 2, lap: 3, status: 'racing',
          intervalToAheadMs: 840, sectorCount: 3, currentLapMs: 9420,
        },
        {
          carId: 'FPV-03', driver: 'RIN', position: 3, lap: 3, status: 'racing',
          intervalToAheadMs: behindGapMs, lastMarkerIndex: markerIndex, lastMarkerRaceMs: markerRaceMs,
          raceElapsedMs: markerRaceMs + 2200, sectorCount: 3, currentLapMs: 10800,
        },
        {
          carId: 'FPV-04', driver: 'KAI', position: 4, lap: 3, status: 'racing',
          intervalToAheadMs: 2810, sectorCount: 3, currentLapMs: 13800,
        },
      ];
    if (!blueFlag) {
      rivals[0].sectorCount = 3;
      rivals[0].currentLapMs = 7200;
    }
    return {
      phase: 'RUNNING',
      phaseCode: 'green',
      carId: 'FPV-02',
      identity: {
        carId: 'FPV-02',
        pilotNo: '07',
        pilotName: 'AYA',
        teamName: 'SDK RACING',
        carName: 'MOMO EV PROTOTYPE',
        displayNumber: '07',
        photoUrl: '',
        comment: 'Stay smooth. Attack the final sector.',
        color: '#43E7FF',
      },
      lap: 3,
      lapCount: 5,
      position: blueFlag ? 3 : 2,
      fieldSize: 4,
      totalTimeMs: 72430,
      currentLapMs: 9420,
      lastLapMs: 23860,
      bestLapMs: 23580,
      overallBestLapMs: 23110,
      laps: [
        { lap: 3, timeMs: 23580 },
        { lap: 2, timeMs: 23860 },
        { lap: 1, timeMs: 24110 },
      ],
      clockRunning: false,
      rivals,
    };
  }

  function startRaceBattleDemo() {
    if (RACE_MAP_FIXTURE_CARS > 0) {
      setRaceState(raceUiPerformance.createRaceFixture(RACE_MAP_FIXTURE_CARS));
      return;
    }
    if (RACE_BATTLE_DEMO || RACE_REAR_ATTENTION_DEMO || RACE_BLUE_FLAG_DEMO) {
      setRaceState(createRaceBattleDemoState(1250, 1, 24_000, RACE_BLUE_FLAG_DEMO));
      if (RACE_REAR_ATTENTION_DEMO) {
        window.setTimeout(() => setRaceState(
          createRaceBattleDemoState(850, 2, 36_000, RACE_BLUE_FLAG_DEMO),
        ), 350);
      }
    }
  }

  function startRaceMilestoneDemo() {
    if (RACE_MILESTONE_DEMO === 'lap') {
      showRaceLapMilestone({
        key: 'demo:lap:4:13444',
        lap: 4,
        lapTimeMs: 13_444,
        isBestLap: true,
        isOverallBest: false,
      });
      return;
    }
    if (RACE_MILESTONE_DEMO === 'goal') {
      raceState.phase = 'FINISHED';
      raceState.phaseCode = 'finished';
      raceState.sessionType = 'race';
      raceState.status = 'finished';
      raceState.carId = raceState.carId || RACE_CAR_ID || 'FPV-02';
      raceState.position = 2;
      raceState.fieldSize = 4;
      raceState.lap = 10;
      raceState.lapCount = 10;
      raceState.totalTimeMs = 134_444;
      raceState.bestLapMs = 12_980;
      raceState.laps = [
        { lap: 10, timeMs: 13_120 },
        { lap: 9, timeMs: 12_980 },
        { lap: 8, timeMs: 13_240 },
      ];
      evaluateRaceAttention();
      renderRaceHud();
      showRaceGoalMilestone();
      scheduleRaceResultSummary();
      return;
    }
    if (RACE_MILESTONE_DEMO === 'safety') {
      raceState.phase = 'PAUSED';
      raceState.phaseCode = 'paused';
      syncRaceSafetyNotification();
      renderRaceHud();
      return;
    }
    if (RACE_MILESTONE_DEMO === 'yellow') {
      raceState.phase = 'RUNNING';
      raceState.phaseCode = 'green';
      raceState.flag = 'yellow';
      syncRaceSafetyNotification();
      renderRaceHud();
      return;
    }
    if (RACE_MILESTONE_DEMO === 'red') {
      raceState.phase = 'PAUSED';
      raceState.phaseCode = 'paused';
      raceState.flag = 'red';
      syncRaceSafetyNotification();
      renderRaceHud();
      return;
    }
    if (RACE_MILESTONE_DEMO === 'wrong-way') {
      raceState.phase = 'RUNNING';
      raceState.phaseCode = 'green';
      raceState.directionStatus = 'wrong_way';
      syncRaceDirectionNotification();
      renderRaceHud();
    }
  }

  function handleRaceStateMessage(message) {
    if (typeof message !== 'string') {
      return false;
    }
    const payload = message.startsWith('RACE:') ? message.slice(5) : message;
    if (!message.startsWith('RACE:') && !payload.trimStart().startsWith('{')) {
      return false;
    }
    try {
      const state = JSON.parse(payload);
      if (!message.startsWith('RACE:') && state?.type !== 'race_state') {
        return false;
      }
      return setRaceState(state);
    } catch (_) {
      return false;
    }
  }

  function updateDriveToggleUi(canSend = dataChannel && dataChannel.readyState === 'open') {
    const disabled = LOCAL_DUMMY_PLUG || Boolean(pendingDrivingMode) || (!canSend && !driveRequested && !DRIVE_UI_TEST_MODE);
    const inputDisabled = LOCAL_GRID_RETURN_INPUT
      ? !window.MomoGridReturnDriveUi?.ready() || window.MomoGridReturnDriveUi.snapshot().busy : disabled;
    btnDrive.disabled = inputDisabled;
    if (driveHudMode) {
      driveHudMode.disabled = inputDisabled;
    }
  }

  function updateConnectionUi() {
    updateDrivingModeUi();
    setText(wsState, ws ? ['connecting', 'open', 'closing', 'closed'][ws.readyState] : 'closed');
    setText(iceState, peerConnection ? peerConnection.iceConnectionState : 'new');
    setText(dcState, dataChannel ? dataChannel.readyState : 'closed');
    setText(linkState, getLinkStatus());
    setText(videoState, getVideoStatus());

    const canSend = dataChannel && dataChannel.readyState === 'open';
    const active = isConnectionActive();
    const lockedByOther = isRoomLockedByOther();
    if (btnReconnect) {
      if (DRIVE_UI_TEST_MODE) {
        btnReconnect.textContent = 'TEST MODE';
        btnReconnect.dataset.state = 'test';
        btnReconnect.disabled = true;
      } else if (active) {
        btnReconnect.textContent = reconnectTimer ? 'CANCEL' : 'DISCONNECT';
        btnReconnect.dataset.state = 'connected';
        btnReconnect.disabled = false;
      } else if (roomLockBusy) {
        btnReconnect.textContent = 'CONNECTING';
        btnReconnect.dataset.state = 'connecting';
        btnReconnect.disabled = true;
      } else if (lockedByOther) {
        btnReconnect.textContent = 'BUSY';
        btnReconnect.dataset.state = 'busy';
        btnReconnect.disabled = true;
      } else {
        btnReconnect.textContent = 'CONNECT';
        btnReconnect.dataset.state = 'idle';
        btnReconnect.disabled = false;
      }
    }
    if (btnSend) {
      btnSend.disabled = !canSend;
    }
    if (btnNeutral) {
      btnNeutral.disabled = !canSend;
    }
    updateDriveToggleUi(canSend);
    if (btnDisconnect) {
      btnDisconnect.disabled = !active;
    }
    if (driveHudConnection) {
      driveHudConnection.disabled = !active;
    }
    updateMicUi();
    updateDriveHud();
  }

  function updateTimerUi() {
    setText(videoState, getVideoStatus());
    setText(uptimeState, getUptimeStatus());
    setText(retryState, getRetryStatus());
    setText(lastEventState, lastEvent);
    setText(diagState, getDiagnosticStatus());
    setText(videoAgeState, getVideoAgeStatus());
    setText(dcRttState, getDcRttStatus());
  }

  function updateRcUi() {
    setText(rcState, getRcStatus());
    const canSend = dataChannel && dataChannel.readyState === 'open';
    if (btnSend) {
      btnSend.disabled = !canSend;
    }
    if (btnNeutral) {
      btnNeutral.disabled = !canSend;
    }
    updateDriveToggleUi(canSend);
  }

  function updateTelemetryUi() {
    // Ingestion/calibration/capture stay synchronous; only presentation waits
    // for the existing HUD frame budget and consumes the latest accepted state.
    telemetryUiDirty = true;
    updateDriveHud();
  }

  function renderTelemetryUi(now) {
    updateVehicleVitals(now);
    updateMotionUi();
    if (!isDebugOsdEnabled()) return;
    setText(telemetryState, getTelemetryStatus());
    const deviceStatus = formatTelemetryDeviceStatus(parseTelemetryFields(lastTelemetry));
    if (deviceStatus) setText(deviceState, deviceStatus);
  }

  function loadM5AudioPreference() {
    try {
      const raw = window.localStorage?.getItem(M5_AUDIO_ENABLED_STORAGE_KEY);
      if (raw === null || raw === undefined) return true;
      return !['0', 'false', 'off'].includes(raw.trim().toLowerCase());
    } catch (_) {
      return true;
    }
  }

  function saveM5AudioPreference(enabled) {
    try {
      window.localStorage?.setItem(M5_AUDIO_ENABLED_STORAGE_KEY, enabled ? '1' : '0');
    } catch (_) {
      // Storage may be unavailable in private or embedded browser contexts.
    }
  }

  async function applyM5AudioPreference(enabled = m5AudioPreferredEnabled, persist = false) {
    m5AudioPreferredEnabled = Boolean(enabled);
    if (persist) saveM5AudioPreference(m5AudioPreferredEnabled);
    if (!m5AudioPlayer) {
      updateM5AudioUi();
      return false;
    }
    const accepted = m5AudioPlayer.setEnabled(m5AudioPreferredEnabled);
    sendM5AudioSubscription();
    updateM5AudioUi();
    return accepted;
  }

  function retryPreferredM5Audio(event) {
    if (event?.isTrusted === false || event?.repeat || event?.target?.closest?.('#btnM5Audio')) return;
    if (!m5AudioPreferredEnabled || m5AudioPlayer?.snapshot().enabled) return;
    m5AudioPlayer?.resumeFromInteraction();
  }

  function updateM5AudioUi(snapshot = null, status = null) {
    const player = m5AudioPlayer;
    const state = snapshot || player?.snapshot();
    const waiting = state?.waitingForInteraction === true;
    if (btnM5Audio) {
      btnM5Audio.textContent = m5AudioPreferredEnabled ? (waiting ? 'M5 Audio On · Waiting' : 'M5 Audio On') : 'M5 Audio';
      btnM5Audio.setAttribute('aria-pressed', m5AudioPreferredEnabled ? 'true' : 'false');
    }
    setElementHidden(btnM5AudioStart, !MEDIA_CONTROLS_VISIBLE || !m5AudioPreferredEnabled || !waiting);
    setText(m5AudioState, status || player?.getStatus() || 'unavailable');
  }

  function updateUiState() {
    updateConnectionUi();
    updateTimerUi();
    updateRcUi();
    updateTelemetryUi();
  }

  function updateDecodedFps(value) {
    setText(fpsState, Number.isFinite(value) ? value.toFixed(1) : 'n/a');
  }

  function updateRenderFps(value) {
    setText(renderFpsState, Number.isFinite(value) ? value.toFixed(1) : 'n/a');
  }

  function getLinkStatus() {
    if (reconnectTimer) {
      return 'reconnecting';
    }
    if (roomLockBusy) {
      return 'locking';
    }
    if (isRoomLockedByOther()) {
      return 'room busy';
    }
    if (!shouldReconnect && !peerConnection && !ws) {
      return 'stopped';
    }
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return 'signaling';
    }
    if (!peerConnection) {
      return 'starting';
    }
    if (peerConnection.connectionState === 'failed') {
      return 'failed';
    }
    if (peerConnection.iceConnectionState === 'connected' ||
        peerConnection.iceConnectionState === 'completed') {
      return 'connected';
    }
    return peerConnection.iceConnectionState;
  }

  function getVideoStatus() {
    if (remoteVideo.videoWidth <= 0) {
      return 'waiting';
    }
    if (isVideoFrozen()) {
      return 'VIDEO LOST';
    }
    return `${remoteVideo.videoWidth}x${remoteVideo.videoHeight}`;
  }

  function getRetryStatus() {
    if (!shouldReconnect) {
      return 'off';
    }
    if (!reconnectTimer) {
      return reconnectCount === 0 ? 'standby' : `${reconnectCount}x`;
    }
    const remaining = Math.max(0, reconnectAfter - performance.now());
    return `${reconnectCount}x ${reconnectReason || 'link'} ${Math.ceil(remaining / 1000)}s`;
  }

  function getUptimeStatus() {
    if (connectedAt === 0) {
      return '0s';
    }
    return formatDuration((performance.now() - connectedAt) / 1000);
  }

  function getDiagnosticStatus() {
    return [
      `rc${reconnectCount}`,
      `vl${eventCounters.videoLost}`,
      `nv${eventCounters.noVideo}`,
      `ws${eventCounters.wsClosed}`,
      `dc${eventCounters.dcClosed}`,
      `rf${eventCounters.roomFull}`,
      `ice${eventCounters.iceFailed}`,
      `pc${eventCounters.pcFailed}`,
    ].join(' ');
  }

  function getVideoAgeStatus() {
    const lastMediaFrameAt = Math.max(lastVideoFrameAt, lastDecodedFrameAt);
    if (lastMediaFrameAt === 0) {
      return 'n/a';
    }
    return `${Math.max(0, performance.now() - lastMediaFrameAt).toFixed(0)}ms`;
  }

  function getTransportSummary() {
    const wsStatus = ws ? ['connecting', 'open', 'closing', 'closed'][ws.readyState] : 'none';
    const iceStatus = peerConnection ? peerConnection.iceConnectionState : 'none';
    const pcStatus = peerConnection ? peerConnection.connectionState : 'none';
    const dcStatus = dataChannel ? dataChannel.readyState : 'none';
    const downlinkStatus = usesWebSocketDownlink()
      ? `ws:${wsStatus}`
      : `dc:${telemetryChannel?.readyState || dataChannel?.readyState || 'none'}`;
    return `ws=${wsStatus} ice=${iceStatus} pc=${pcStatus} control_dc=${dcStatus} downlink=${downlinkStatus} video=${getVideoAgeStatus()}`;
  }

  function recordEvent(type, detail = '') {
    const elapsedMs = performance.now();
    const entry = {
      at: new Date().toISOString(),
      elapsedMs: Math.round(elapsedMs),
      type,
      detail,
      transport: getTransportSummary(),
      reconnectCount,
    };
    eventLog.push(entry);
    if (eventLog.length > 100) {
      eventLog.shift();
    }
    lastEvent = detail ? `${type}: ${detail}` : type;
    window.localStorage?.setItem('fpvViewerLastEvents', JSON.stringify(eventLog.slice(-20)));
    console.info('[FPV]', entry);
  }

  function dispatchShadowCaptureEvent(type, detail = {}) {
    if (window.fpvCpuShadowCapture?.running !== true) {
      return;
    }
    window.dispatchEvent(new CustomEvent(`fpv-shadow-${type}`, {
      detail,
    }));
  }

  function snapshotDataChannelForCapture(channel) {
    if (!channel) {
      return {
        label: null,
        ready_state: 'closed',
        ordered: null,
        max_retransmits: null,
        protocol: null,
        id: null,
        transport_generation: null,
      };
    }
    return {
      label: channel.label || null,
      ready_state: channel.readyState || null,
      ordered: channel.ordered === true,
      max_retransmits: channel.maxRetransmits ?? null,
      protocol: channel.protocol || null,
      id: channel.id ?? null,
      transport_generation: channel.fpvTransportGeneration ?? null,
    };
  }

  function stopShadowCaptureForTransport(reason) {
    const pending = window.fpvCpuShadowCapture?.requestStop?.(reason);
    pending?.catch?.((error) => {
      recordEvent('CPU capture stop failed', error?.message || String(error));
    });
  }

  function formatDuration(seconds) {
    const totalSeconds = Math.max(0, Math.floor(seconds));
    const minutes = Math.floor(totalSeconds / 60);
    const rest = totalSeconds % 60;
    if (minutes === 0) {
      return `${rest}s`;
    }
    return `${minutes}m${rest.toString().padStart(2, '0')}s`;
  }

  function isVideoFrozen() {
    const lastMediaFrameAt = Math.max(lastVideoFrameAt, lastDecodedFrameAt);
    if (!peerConnection || remoteVideo.videoWidth <= 0 || lastMediaFrameAt === 0) {
      return false;
    }
    return performance.now() - lastMediaFrameAt > VIDEO_FREEZE_TIMEOUT_MS;
  }

  function resetRenderFpsWindow() {
    fpsFrameCount = 0;
    fpsStartedAt = performance.now();
    lastPresentedQuality = null;
    updateRenderFps(null);
  }

  function startFpsMonitor() {
    document.addEventListener('visibilitychange', resetRenderFpsWindow);
    if ('requestVideoFrameCallback' in remoteVideo) {
      const onVideoFrame = () => {
        lastVideoFrameAt = performance.now();
        fpsFrameCount += 1;
        remoteVideo.requestVideoFrameCallback(onVideoFrame);
      };
      remoteVideo.requestVideoFrameCallback(onVideoFrame);
    }
  }

  // Reuse the existing 1 Hz stats timer, including when no frame callback arrives.
  function sampleRenderFps(now) {
    if (!peerConnection || document.hidden) {
      resetRenderFpsWindow();
      return;
    }
    const elapsed = now - fpsStartedAt;
    if ('requestVideoFrameCallback' in remoteVideo) {
      updateRenderFps(elapsed > 0 ? fpsFrameCount * 1000 / elapsed : null);
    } else if (remoteVideo.getVideoPlaybackQuality) {
      const quality = remoteVideo.getVideoPlaybackQuality();
      const previous = lastPresentedQuality;
      const valid = previous && elapsed > 0
        && Number.isFinite(quality.totalVideoFrames) && Number.isFinite(quality.droppedVideoFrames)
        && Number.isFinite(previous.totalVideoFrames) && Number.isFinite(previous.droppedVideoFrames)
        && quality.totalVideoFrames >= previous.totalVideoFrames
        && quality.droppedVideoFrames >= previous.droppedVideoFrames;
      const totalDelta = valid ? quality.totalVideoFrames - previous.totalVideoFrames : null;
      const presented = valid ? totalDelta - (quality.droppedVideoFrames - previous.droppedVideoFrames) : null;
      updateRenderFps(presented !== null && presented >= 0 ? presented * 1000 / elapsed : null);
      // Preserve the existing watchdog's observation of total-frame progress.
      if (previous && quality.totalVideoFrames > previous.totalVideoFrames) lastVideoFrameAt = now;
      lastPresentedQuality = { totalVideoFrames: quality.totalVideoFrames, droppedVideoFrames: quality.droppedVideoFrames };
    } else {
      updateRenderFps(null);
    }
    fpsFrameCount = 0;
    fpsStartedAt = now;
  }

  function buildCommand() {
    return `S:${steeringInput.value},T:${throttleInput.value}`;
  }

  function syncCommandFromSliders() {
    if (STANDBY_RETURN && rcDriveEnabled) {
      const steering = (Number(steeringInput.value) - 1500) / Math.max(1, Math.abs(RC_STEERING_THROW));
      const pwm = Number(throttleInput.value) - 1500;
      standbyInput = { sequence: ++standbyInputSequence, capturedAt: performance.now(),
        steering: Math.max(-1, Math.min(1, steering)),
        throttle: Math.max(0, Math.min(1, pwm / Math.max(1, getThrottleGearMax() - 1500))),
        brake: Math.max(0, Math.min(1, -pwm / Math.max(1, 1500 - getThrottleGearMin()))) };
    }
    steeringValue.value = steeringInput.value;
    throttleValue.value = throttleInput.value;
    lastRcCommand = buildCommand();
    if (dataTextInput) {
      dataTextInput.value = lastRcCommand;
    }
    updateRcUi();
    syncVirtualJoystickFromRcInputs();
    sendFfbState();
  }

  function scheduleFfbReconnect() {
    if (!FFB_ENABLED || ffbShuttingDown || ffbReconnectTimer) return;
    ffbReconnectTimer = window.setTimeout(() => {
      ffbReconnectTimer = 0;
      const state = ffbClient?.snapshot();
      if (state && !state.connected && !state.connecting) ffbClient.connect();
    }, FFB_RECONNECT_DELAY_MS);
  }

  function describeFfbIndicator(snapshot, options) {
    const state = snapshot || {};
    if (!options.enabled) return { state: 'idle', label: 'FFB 無効', detail: 'FFBは設定で無効です。出力していません。' };
    if (!['esc_rpm', 'control_proxy'].includes(options.speedMode)) {
      return { state: 'error', label: 'FFB 設定エラー', detail: 'FFB速度モードの設定が不正です。出力を停止しています。' };
    }
    if (state.updateRequired) return { state: 'error', label: 'FFB 更新が必要', detail: 'FFB Bridgeの更新が必要です。出力を停止しています。' };
    if (state.lastError) return { state: 'error', label: 'FFB エラー', detail: String(state.lastError) };
    if (!state.connected) {
      return state.connecting
        ? { state: 'waiting', label: 'FFB 接続中', detail: 'FFB Bridgeに接続中です。まだ出力していません。' }
        : { state: 'warning', label: 'FFB 未接続', detail: 'FFB Bridgeに未接続です。FFB出力はありません。Bridgeの起動と接続先を確認してください。' };
    }
    if (!state.acquired) return { state: 'waiting', label: 'FFB デバイス準備中', detail: 'Bridge接続済み。ハンコンを取得できていません。FFB出力はありません。' };
    const preset = `強度：${options.preset}。`;
    if (!options.driveEnabled || !options.outputEnabled) {
      return { state: 'idle', label: 'FFB 待機', detail: `ハンコン接続済み。Drive OFF／準備中または車体通信待ちのため、FFB出力は停止しています。${preset}` };
    }
    const speed = state.lastStatus?.speedStatus;
    const motion = state.lastStatus?.motionSource;
    const speedLabel = speed === 'control_proxy' ? '操作量による速度推定' : speed === 'fresh' ? 'ESC速度' : '速度不明';
    if (!state.lastStatus?.dynamics?.enabled) {
      return { state: 'waiting', label: 'FFB 出力確認中', detail: `ハンコン接続済み。Bridgeから有効な出力状態が届くのを待っています。${preset}` };
    }
    const limited = !motion?.valid || !['control_proxy', 'fresh'].includes(speed);
    return {
      state: limited ? 'warning' : 'ready',
      label: limited ? 'FFB 一部効果制限' : 'FFB 正常',
      detail: `FFB V4：${speedLabel}。${motion?.valid ? 'IMU効果 ON。' : 'IMU効果 OFF。'}${preset}`,
    };
  }

  function renderCockpitIndicator(element, status) {
    if (!element) return;
    setDatasetIfChanged(element, 'state', status.state);
    const summary = element.querySelector('summary');
    setAttributeIfChanged(summary, 'aria-label', `${status.label}。クリックで詳細`);
    setAttributeIfChanged(summary, 'title', status.detail);
    setText(element.querySelector('.cockpit-status-symbol'),
      status.state === 'ready' ? '✓' : status.state === 'idle' ? '–' : status.state === 'waiting' ? '…' : '!');
    setText(element.querySelector('.cockpit-status-detail'), status.detail);
  }

  function updateFfbIndicator(snapshot = ffbClient?.snapshot?.()) {
    renderCockpitIndicator(ffbStatus, describeFfbIndicator(snapshot, {
      enabled: FFB_ENABLED,
      driveEnabled: rcDriveEnabled,
      outputEnabled: ffbOutputEnabled,
      speedMode: FFB_SPEED_MODE,
      preset: activeFfbPreset,
    }));
  }

  function updateFfbState(snapshot = ffbClient?.snapshot?.()) {
    updateFfbIndicator(snapshot);
    if (!FFB_ENABLED) return;
    const state = snapshot || { connected: false, connecting: false, acquired: false, devices: [], lastError: '' };
    if (state.updateRequired) return;
    const devices = Array.isArray(state.devices) ? state.devices : [];
    if (!state.connected) {
      ffbAcquireRequestedDeviceId = '';
      ffbForceActive = false;
      if (!state.connecting) scheduleFfbReconnect();
      return;
    }
    if (!state.acquired) {
      const device = devices.find((candidate) => candidate?.isFfbCapable && supportsConstantForce(candidate.capabilities));
      const deviceId = String(device?.id || '');
      if (deviceId && ffbAcquireRequestedDeviceId !== deviceId) {
        ffbAcquireRequestedDeviceId = deviceId;
        ffbClient?.acquire(deviceId);
      }
      return;
    }
    ffbAcquireRequestedDeviceId = String(state.selectedDeviceId || ffbAcquireRequestedDeviceId);
    sendFfbState();
  }

  function sendFfbState() {
    if (!ffbClient) return;
    const snapshot = ffbClient.snapshot();
    if (!snapshot.acquired) {
      if (ffbForceActive) {
        ffbClient.stopAll();
        ffbForceActive = false;
      }
      ffbDashboardActive = false;
      return;
    }
    const nowMs = performance.now();
    const dashboardSupported = snapshot.deviceProfile?.id === 'cammus-c5'
      && ffbClient.supportsFeature?.('dashboardTelemetryV1');
    const dashboardSpeed = dashboardSupported ? getFfbVehicleSpeedState(nowMs) : null;
    sendCammusC5DashboardState(dashboardSupported, dashboardSpeed, nowMs);
    if (!ffbOutputEnabled || !rcDriveEnabled) {
      if (ffbForceActive) {
        ffbClient.stopAll();
        ffbForceActive = false;
      }
      return;
    }
    const supportsVehicleDynamics = ffbClient.supportsFeature?.('vehicleDynamicsV4');
    if (!supportsVehicleDynamics) {
      if (!ffbNativeProtocolWarningShown) {
        console.warn('FFB Bridge must support vehicleDynamicsV4. Update the Native Bridge.');
        ffbNativeProtocolWarningShown = true;
      }
      if (ffbForceActive) ffbClient.stopAll();
      ffbForceActive = false;
      return;
    }
    ffbNativeProtocolWarningShown = false;
    if (!['esc_rpm', 'control_proxy'].includes(FFB_SPEED_MODE)) {
      if (ffbForceActive) ffbClient.stopAll();
      ffbForceActive = false;
      return;
    }
    const imuStream = telemetryTracker?.getSnapshot(nowMs).streams
      .find((stream) => stream.src === imuDriveModule.IMU_SOURCE);
    const imuGate = imuDriveCalibration.snapshot();
    const motion = window.FpvFfbBridge.createMotionSampleV4(
      imuStream, imuGate.imuEffectsEnabled, nowMs);
    const speed = dashboardSpeed || getFfbVehicleSpeedState(nowMs);
    const control = getFfbControlIntent();
    const sent = ffbClient.sendVehicleDynamics({
      enabled: true,
      preset: activeFfbPreset,
      steering: Math.max(-1, Math.min(1, (Number(steeringInput?.value || 1500) - 1500) / 500)),
      speedMode: FFB_SPEED_MODE,
      propulsionIntent: control.propulsion,
      brakeIntent: control.brake,
      speedFresh: speed.fresh,
      wheelSpeedKph: speed.kph,
      speedConfidence: speed.confidence,
      speedFullKph: VEHICLE_FFB_SPEED_FULL_KPH,
      speedSource: speed.source,
      vehicleProfileId: VEHICLE_SPEED_PROFILE_ID || (VEHICLE_SPEED_PROFILE_READY ? 'url-speed-profile' : ''),
      speedBootId: speed.bootId,
      speedSequence: speed.sequence,
      speedSampleTimeUs: speed.sampleTimeUs,
      speedAgeMs: speed.ageMs,
      speedMaxAgeMs: speed.maxAgeMs,
      baseFriction: FFB_BASE_FRICTION,
      parkingFriction: FFB_PARKING_FRICTION,
      baseDamper: FFB_BASE_DAMPER,
      speedDamper: FFB_SPEED_DAMPER,
      motion,
      imuGate: {
        state: imuGate.state, reason: imuGate.reason, bootId: imuGate.bootId,
        calibrationId: imuGate.calibrationId,
        lastTelemetryAgeMs: imuGate.lastTelemetryAgeMs ?? 0,
      },
      hp: Number.isFinite(Number(vehicleHealth?.hp)) ? Number(vehicleHealth.hp) : 100,
      cornerDirectionSign: FFB_CORNER_DIRECTION_SIGN,
    });
    ffbForceActive = sent;
  }

  function sendCammusC5DashboardState(supported, speed, nowMs) {
    if (!supported) {
      ffbDashboardActive = false;
      return;
    }
    if (!rcDriveEnabled) {
      if (ffbDashboardActive) ffbClient.clearDashboard();
      ffbDashboardActive = false;
      ffbDashboardGearCue = null;
      ffbDashboardLastSentAt = nowMs;
      return;
    }
    if (nowMs - ffbDashboardLastSentAt < (1000 / 30)) return;
    ffbDashboardLastSentAt = nowMs;
    const gearCue = getCammusC5DashboardGearCue(nowMs);
    const boostActive = vehicleGameplay?.boostState === 'active';
    ffbDashboardActive = ffbClient.sendDashboardTelemetry({
      enabled: true,
      speedFresh: gearCue ? true : speed?.fresh === true,
      speedKph: gearCue ? gearCue.displayKph : Number(speed?.kph) || 0,
      rpmFresh: boostActive || speed?.rpmFresh === true,
      rpmRatio: boostActive ? 1 : Number(speed?.rpmRatio) || 0,
      sourceAgeMs: gearCue || boostActive ? 0 : Number(speed?.ageMs),
      sourceMaxAgeMs: Number(speed?.maxAgeMs) || 500,
    });
  }

  function startCammusC5DashboardGearCue(gear, nowMs = performance.now()) {
    const nextGear = Number(gear);
    if (!rcDriveEnabled || !Number.isInteger(nextGear) || nextGear < 1 || nextGear > 4) return;
    ffbDashboardGearCue = { gear: nextGear, startedAt: nowMs };
    ffbDashboardLastSentAt = Number.NEGATIVE_INFINITY;
  }

  function getCammusC5DashboardGearCue(nowMs) {
    if (!ffbDashboardGearCue) return null;
    const elapsedMs = Math.max(0, nowMs - ffbDashboardGearCue.startedAt);
    if (elapsedMs >= C5_DASHBOARD_GEAR_CUE_MS) {
      ffbDashboardGearCue = null;
      return null;
    }
    return {
      displayKph: ffbDashboardGearCue.gear * 11.1,
    };
  }

  function stopFfbOutput() {
    ffbOutputEnabled = false;
    ffbForceActive = false;
    ffbDashboardActive = false;
    ffbClient?.stopAll();
  }

  function normalizeFfbPreset(value) {
    const preset = String(value || '').toLowerCase();
    return Object.prototype.hasOwnProperty.call(FFB_PRESETS, preset) ? preset : 'medium';
  }

  function getFfbCapabilities(value) {
    if (!value || value.effectsEnumerated !== true) {
      return { constantForce: true, friction: true, damper: true };
    }
    return {
      constantForce: value.constantForce === true,
      friction: value.friction === true,
      damper: value.damper === true,
    };
  }

  function supportsConstantForce(value) {
    return getFfbCapabilities(value).constantForce;
  }

  function updateFfbPresetControls() {
    updateFfbIndicator();
    if (ffbPresetControls) {
      ffbPresetControls.hidden = !FFB_ENABLED;
    }
    for (const button of ffbPresetButtons) {
      const selected = button.dataset.ffbPreset === activeFfbPreset;
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
      button.title = `FFB ${FFB_PRESETS[button.dataset.ffbPreset]?.label || button.dataset.ffbPreset}`;
    }
  }

  function setFfbPreset(preset, source = 'ui') {
    if (source === 'ui' && operationTutorial?.skip()) { recordEvent('tutorial skipped', 'ffb_control'); return; }
    if (!FFB_ENABLED) return;
    const next = normalizeFfbPreset(preset);
    if (next === activeFfbPreset) return;
    activeFfbPreset = next;
    updateFfbPresetControls();
    sendFfbState();
    recordEvent('ffb preset', `${next} via ${source}`);
  }

  function cycleFfbPreset() {
    if (document.hidden || acknowledgeWheelUi()) return;
    const presets = Object.keys(FFB_PRESETS);
    const currentIndex = presets.indexOf(activeFfbPreset);
    setFfbPreset(presets[(currentIndex + 1) % presets.length], 'gamepad');
  }

  function acknowledgeWheelUi() {
    // The stop gate remains in charge even while an error or a retry is visible.
    if (standbyReturn?.acknowledge()) { recordEvent('wheel confirm', 'standby_return'); return true; }
    const reload = document.querySelector('.pilot-load-error [data-wheel-confirm]');
    if (reload) { reload.click(); return true; }
    if (isMenuOpen()) { setMenuOpen(false); recordEvent('wheel confirm', 'menu_close'); return true; }
    const settings = document.querySelector('.operation-settings[open]');
    if (settings) { settings.open = false; recordEvent('wheel confirm', 'tutorial_settings_close'); return true; }
    if (operationTutorial?.skip()) { recordEvent('tutorial skipped', 'ffb_button'); return true; }
    return false;
  }

  function showPilotLoadError(message) {
    const notice = document.createElement('section'); notice.className = 'pilot-load-error';
    notice.setAttribute('role', 'alertdialog'); notice.setAttribute('aria-label', '画面の読み込みエラー');
    notice.style.cssText = 'position:fixed;top:15%;left:10%;z-index:60;background:#742d2b;color:white;padding:20px';
    notice.innerHTML = '<p></p><button data-wheel-confirm>再読み込み（FFBボタン）</button>';
    notice.querySelector('p').textContent = message;
    notice.querySelector('button').onclick = () => location.reload(); document.body.append(notice);
  }

  function initializeFfb() {
    if (!FFB_ENABLED) return;
    if (!window.FpvFfbBridge?.FfbBridgeClient) {
      console.warn('FFB Bridge client script was not loaded');
      updateFfbIndicator({ lastError: 'FFB Bridgeのスクリプトを読み込めませんでした。ページを再読み込みしてください。' });
      return;
    }
    ffbClient = new window.FpvFfbBridge.FfbBridgeClient({
      url: FFB_BRIDGE_URL,
      onState: updateFfbState,
    });
    ffbSendTimer = window.setInterval(sendFfbState, FFB_SEND_INTERVAL_MS);
    ffbClient.connect();
  }

  function sendCommand(command, options = {}) {
    if (LOCAL_DUMMY_PLUG) return false; // No browser RC may overwrite the independent process.
    const trackRc = options.trackRc !== false;
    const captureRunning = window.fpvCpuShadowCapture?.running === true;
    const sentAtMs = captureRunning ? performance.now() : null;
    if (!dataChannel || dataChannel.readyState !== 'open') {
      if (captureRunning) {
        dispatchShadowCaptureEvent('command', {
          command,
          line: `${command}\n`,
          sent: false,
          local_send_accepted: false,
          remote_applied: null,
          sent_at_ms: sentAtMs,
          drive_enabled: rcDriveEnabled,
          reason: 'datachannel_not_open',
          data_channel: snapshotDataChannelForCapture(dataChannel),
        });
      }
      return false;
    }
    try {
      dataChannel.send(`${command}\n`);
      if (trackRc) lastRcCommand = command;
      if (captureRunning) {
        dispatchShadowCaptureEvent('command', {
          command,
          line: `${command}\n`,
          sent: true,
          local_send_accepted: true,
          remote_applied: null,
          sent_at_ms: sentAtMs,
          drive_enabled: rcDriveEnabled,
          data_channel: snapshotDataChannelForCapture(dataChannel),
        });
      }
      return true;
    } catch (error) {
      if (captureRunning) {
        dispatchShadowCaptureEvent('command', {
          command,
          line: `${command}\n`,
          sent: false,
          local_send_accepted: false,
          remote_applied: null,
          sent_at_ms: sentAtMs,
          drive_enabled: rcDriveEnabled,
          reason: 'send_failed',
          error: error.message || String(error),
          data_channel: snapshotDataChannelForCapture(dataChannel),
        });
      }
      return false;
    }
  }

  function getRcStatus() {
    const mode = rcDriveEnabled ? 'drive' : 'manual';
    const link = dataChannel && dataChannel.readyState === 'open' ? 'open' : 'wait';
    const gamepad = GAMEPAD_ENABLED ? ` ${lastGamepadStatus}` : '';
    return `${mode} ${link} g${currentGear} ${lastRcCommand}${gamepad}`;
  }

  function getTelemetryStatus() {
    const escSnapshot = getCurrentEscSnapshot();
    const esc = escSnapshot?.state?.esc;
    if (esc) {
      const rpm = Number.isInteger(esc.rpm) ? esc.rpm : '--';
      const voltage = Number.isFinite(esc.v) ? esc.v.toFixed(2) : '--';
      const escTemperature = Number.isFinite(esc.tc) ? esc.tc.toFixed(0) : '--';
      const motorTemperature = Number.isFinite(esc.tm) ? esc.tm.toFixed(0) : '--';
      return `ESC ${rpm}RPM ${voltage}V E${escTemperature}C M${motorTemperature}C${escSnapshot.stale ? ' STALE' : ''}`;
    }
    return lastTelemetry;
  }

  function getCurrentEscSnapshot(nowMs = performance.now()) {
    if (DRIVE_UI_TEST_ESC) {
      return {
        lastStateAt: nowMs,
        stale: false,
        state: {
          esc: {
            rpm: DRIVE_UI_TEST_ESC_RPM,
            v: DRIVE_UI_TEST_ESC_VOLTAGE,
            tc: DRIVE_UI_TEST_ESC_TEMPERATURE,
            tm: DRIVE_UI_TEST_MOTOR_TEMPERATURE,
          },
          q: { ok: true },
        },
      };
    }
    return telemetryTracker?.getSnapshot(nowMs).primaryEsc || null;
  }

  function normalizeMotorMechanicalRpm(rpm) {
    if (!Number.isFinite(rpm)) return null;
    const scaled = Math.abs(rpm) * VEHICLE_RPM_SCALE;
    return VEHICLE_RPM_KIND === 'electrical'
      ? scaled / VEHICLE_MOTOR_POLE_PAIRS
      : scaled;
  }

  function estimateVehicleSpeedKph(rpm) {
    const mechanicalRpm = normalizeMotorMechanicalRpm(rpm);
    if (!Number.isFinite(mechanicalRpm) || !VEHICLE_SPEED_PROFILE_READY) return null;
    if (VEHICLE_RPM_TO_KPH > 0) return mechanicalRpm * VEHICLE_RPM_TO_KPH;
    const wheelRpm = mechanicalRpm / VEHICLE_OVERALL_GEAR_RATIO;
    return wheelRpm * (VEHICLE_TIRE_ROLLOUT_MM / 1000) * 60 / 1000;
  }

  function getDashboardRpmFull() {
    if (!VEHICLE_DASHBOARD_RPM_SCALE_FROM_THROTTLE_LIMIT) {
      return VEHICLE_DASHBOARD_RPM_FULL;
    }
    const activeGear = vehicleGameplay?.boostState === 'active' ? 4 : currentGear;
    const activeThrottleMax = RC_THROTTLE_GEAR_MAX_VALUES[activeGear - 1];
    const referenceThrottleMax = RC_THROTTLE_GEAR_MAX_VALUES[
      VEHICLE_DASHBOARD_RPM_REFERENCE_GEAR - 1
    ];
    const activeSpan = Number(activeThrottleMax) - 1500;
    const referenceSpan = Number(referenceThrottleMax) - 1500;
    if (!(activeSpan > 0) || !(referenceSpan > 0)) {
      return VEHICLE_DASHBOARD_RPM_FULL;
    }
    return VEHICLE_DASHBOARD_RPM_FULL * activeSpan / referenceSpan;
  }

  function getFfbControlIntent() {
    const pulse = Number(throttleInput?.value || 1500);
    if (!Number.isFinite(pulse)) return { propulsion: 0, brake: 0 };
    if (pulse >= 1500) {
      const span = Math.max(1, getThrottleGearMax() - 1500);
      return { propulsion: Math.max(0, Math.min(1, (pulse - 1500) / span)), brake: 0 };
    }
    const span = Math.max(1, 1500 - getThrottleGearMin());
    return { propulsion: 0, brake: Math.max(0, Math.min(1, (1500 - pulse) / span)) };
  }

  function getFfbVehicleSpeedState(nowMs = performance.now()) {
    const snapshot = getCurrentEscSnapshot(nowMs);
    const rpm = Number(snapshot?.state?.esc?.rpm);
    const mechanicalRpm = normalizeMotorMechanicalRpm(rpm);
    const kph = estimateVehicleSpeedKph(rpm);
    const dashboardRpmFull = getDashboardRpmFull();
    const transportAgeMs = Number.isFinite(snapshot?.lastStateAt)
      ? Math.max(0, nowMs - snapshot.lastStateAt)
      : Number.POSITIVE_INFINITY;
    const sourceAgeMs = Number.isFinite(snapshot?.state?.q?.age)
      ? Math.max(0, Number(snapshot.state.q.age))
      : 0;
    const ageMs = transportAgeMs + sourceAgeMs;
    const maxAgeMs = Number.isFinite(snapshot?.staleThresholdMs)
      ? Math.max(50, Number(snapshot.staleThresholdMs))
      : 500;
    const fresh = Boolean(
      snapshot
      && !snapshot.stale
      && snapshot.state?.q?.ok !== false
      && ageMs <= maxAgeMs
      && Number.isFinite(kph),
    );
    const rpmFresh = Boolean(fresh && Number.isFinite(mechanicalRpm) && dashboardRpmFull > 0);
    return {
      fresh,
      kph: fresh ? Math.max(0, kph) : 0,
      confidence: fresh ? VEHICLE_SPEED_CONFIDENCE : 0,
      source: fresh ? 'esc-rpm' : 'unavailable',
      rpmFresh,
      rpmRatio: rpmFresh ? Math.max(0, Math.min(1, mechanicalRpm / dashboardRpmFull)) : 0,
      dashboardRpmFull: rpmFresh ? dashboardRpmFull : 0,
      bootId: typeof snapshot?.state?.boot === 'string' ? snapshot.state.boot : '',
      sequence: Number.isInteger(snapshot?.state?.seq) ? snapshot.state.seq : -1,
      sampleTimeUs: Number.isSafeInteger(snapshot?.state?.t_us) ? snapshot.state.t_us : -1,
      ageMs: Number.isFinite(ageMs) ? ageMs : -1,
      maxAgeMs,
    };
  }

  function renderVehicleSpeed(snapshot, nowMs = performance.now()) {
    if (!vehicleSpeedGauge) return;
    const esc = snapshot?.state?.esc;
    const rpm = Number(esc?.rpm);
    const stale = Boolean(snapshot?.stale || snapshot?.state?.q?.ok === false);
    if (!snapshot || !Number.isFinite(rpm)) {
      displayedVehicleSpeedKph = null;
      lastVehicleSpeedSourceAt = null;
      vehicleSpeedGauge.dataset.state = stale ? 'stale' : 'waiting';
      setText(vehicleSpeedLabel, 'EST. WHEEL SPEED');
      setText(vehicleSpeedValue, '--');
      setText(vehicleSpeedUnit, 'KM/H');
      setText(vehicleSpeedStatus, stale ? 'STALE' : 'WAIT');
      return;
    }
    if (stale) {
      displayedVehicleSpeedKph = null;
      lastVehicleSpeedSourceAt = null;
      vehicleSpeedGauge.dataset.state = 'stale';
      setText(vehicleSpeedLabel, 'EST. WHEEL SPEED');
      setText(vehicleSpeedValue, '--');
      setText(vehicleSpeedUnit, 'KM/H');
      setText(vehicleSpeedStatus, 'STALE');
      return;
    }

    const targetKph = estimateVehicleSpeedKph(rpm);
    if (!Number.isFinite(targetKph)) {
      const mechanicalRpm = normalizeMotorMechanicalRpm(rpm);
      vehicleSpeedGauge.dataset.state = 'profile-required';
      setText(vehicleSpeedLabel, 'MOTOR SPEED');
      setText(vehicleSpeedValue, Math.round(mechanicalRpm).toLocaleString('en-US'));
      setText(vehicleSpeedUnit, 'RPM');
      setText(vehicleSpeedStatus, 'PROFILE');
      vehicleSpeedGauge.setAttribute('aria-label', `Motor speed ${Math.round(mechanicalRpm)} RPM, vehicle speed profile required`);
      return;
    }

    const sourceAt = Number.isFinite(snapshot.lastStateAt) ? snapshot.lastStateAt : nowMs;
    if (lastVehicleSpeedSourceAt !== sourceAt) {
      displayedVehicleSpeedKph = Number.isFinite(displayedVehicleSpeedKph)
        ? displayedVehicleSpeedKph + (targetKph - displayedVehicleSpeedKph) * 0.58
        : targetKph;
      lastVehicleSpeedSourceAt = sourceAt;
    }
    const shownKph = Math.max(0, displayedVehicleSpeedKph ?? targetKph);
    vehicleSpeedGauge.dataset.state = 'active';
    setText(vehicleSpeedLabel, 'EST. WHEEL SPEED');
    setText(vehicleSpeedValue, shownKph.toFixed(1));
    setText(vehicleSpeedUnit, 'KM/H');
    setText(vehicleSpeedStatus, 'EST');
    vehicleSpeedGauge.setAttribute('aria-label', `Estimated wheel speed ${shownKph.toFixed(1)} kilometers per hour`);
  }

  function classifyLowVital(value, warning, critical, previous, hysteresis) {
    return window.FpvTelemetry?.classifyLowTelemetryValue?.(
      value,
      warning,
      critical,
      previous,
      hysteresis,
    ) || 'unavailable';
  }

  function classifyHighVital(value, warning, critical, previous, hysteresis) {
    if (!Number.isFinite(value)) return 'unavailable';
    if (previous === 'critical' && value >= critical - hysteresis) return 'critical';
    if (previous === 'warning' && value >= warning - hysteresis) {
      return value >= critical ? 'critical' : 'warning';
    }
    if (value >= critical) return 'critical';
    if (value >= warning) return 'warning';
    return 'normal';
  }

  function renderVehicleVital(root, valueNode, statusNode, value, unit, state, digits = 0) {
    if (!root) return;
    root.dataset.state = state;
    const labels = {
      normal: 'OK',
      warning: unit === 'V' ? 'LOW' : 'HOT',
      critical: unit === 'V' ? 'CRIT' : 'OVER',
      stale: 'STALE',
      unavailable: 'N/A',
      waiting: 'WAIT',
    };
    const readable = Number.isFinite(value) && !['stale', 'waiting', 'unavailable'].includes(state)
      ? value.toFixed(digits)
      : '--';
    setText(valueNode, readable);
    setText(statusNode, labels[state] || 'WAIT');
    root.setAttribute(
      'aria-label',
      `${root.dataset.label || 'Vehicle telemetry'} ${readable} ${unit}, ${labels[state] || state}`,
    );
  }

  function updateVehicleVitals(nowMs = performance.now()) {
    if (!vehicleVitals) return;
    const snapshot = getCurrentEscSnapshot(nowMs);
    updateVehicleStatusClusterVisibility(snapshot);
    renderVehicleSpeed(snapshot, nowMs);
    const esc = snapshot?.state?.esc;
    if (!snapshot || !esc) {
      for (const key of Object.keys(vehicleVitalStates)) vehicleVitalStates[key] = 'waiting';
      renderVehicleVital(vehicleVoltageVital, vehicleVoltageValue, vehicleVoltageStatus, NaN, 'V', 'waiting', 1);
      renderVehicleVital(vehicleEscTempVital, vehicleEscTempValue, vehicleEscTempStatus, NaN, 'C', 'waiting');
      renderVehicleVital(vehicleMotorTempVital, vehicleMotorTempValue, vehicleMotorTempStatus, NaN, 'C', 'waiting');
      return;
    }
    if (snapshot.stale || snapshot.state?.q?.ok === false) {
      for (const key of Object.keys(vehicleVitalStates)) vehicleVitalStates[key] = 'stale';
      renderVehicleVital(vehicleVoltageVital, vehicleVoltageValue, vehicleVoltageStatus, NaN, 'V', 'stale', 1);
      renderVehicleVital(vehicleEscTempVital, vehicleEscTempValue, vehicleEscTempStatus, NaN, 'C', 'stale');
      renderVehicleVital(vehicleMotorTempVital, vehicleMotorTempValue, vehicleMotorTempStatus, NaN, 'C', 'stale');
      return;
    }

    vehicleVitalStates.voltage = classifyLowVital(
      Number(esc.v),
      VEHICLE_VOLTAGE_WARNING_V,
      VEHICLE_VOLTAGE_CRITICAL_V,
      vehicleVitalStates.voltage,
      0.2,
    );
    vehicleVitalStates.escTemperature = classifyHighVital(
      Number(esc.tc),
      VEHICLE_ESC_TEMP_WARNING_C,
      VEHICLE_ESC_TEMP_CRITICAL_C,
      vehicleVitalStates.escTemperature,
      3,
    );
    vehicleVitalStates.motorTemperature = classifyHighVital(
      Number(esc.tm),
      VEHICLE_MOTOR_TEMP_WARNING_C,
      VEHICLE_MOTOR_TEMP_CRITICAL_C,
      vehicleVitalStates.motorTemperature,
      3,
    );
    renderVehicleVital(
      vehicleVoltageVital,
      vehicleVoltageValue,
      vehicleVoltageStatus,
      Number(esc.v),
      'V',
      vehicleVitalStates.voltage,
      1,
    );
    renderVehicleVital(
      vehicleEscTempVital,
      vehicleEscTempValue,
      vehicleEscTempStatus,
      Number(esc.tc),
      'C',
      vehicleVitalStates.escTemperature,
    );
    renderVehicleVital(
      vehicleMotorTempVital,
      vehicleMotorTempValue,
      vehicleMotorTempStatus,
      Number(esc.tm),
      'C',
      vehicleVitalStates.motorTemperature,
    );
  }

  function getDcRttStatus() {
    if (dcRttMs === null) {
      return 'n/a';
    }
    const ageMs = lastDcPongAt > 0 ? performance.now() - lastDcPongAt : 0;
    return `${dcRttMs.toFixed(1)}ms ${formatDuration(ageMs / 1000)} ago`;
  }

  function parseTelemetryFields(message) {
    const fields = {};
    for (const token of message.split(/\s+/)) {
      const pos = token.indexOf('=');
      if (pos <= 0) {
        continue;
      }
      fields[token.slice(0, pos)] = token.slice(pos + 1);
    }
    return fields;
  }

  function formatTelemetryDeviceStatus(fields) {
    const parts = [];
    if (fields.host) {
      updateHostUi(fields.host);
    }
    if (fields.temp) {
      parts.push(fields.temp);
    }
    if (fields.thr) {
      parts.push(fields.thr);
    }
    if (fields.uv === '1') {
      parts.push('UV!');
    } else if (fields.uv_seen === '1') {
      parts.push('uvSeen');
    } else if (fields.uv || fields.uv_seen || fields.thr) {
      parts.push('PWRok');
    }
    if (fields.vcore) {
      parts.push(`core${fields.vcore}`);
    }
    if (fields.rssi) {
      parts.push(fields.rssi);
    }
    if (fields.freq) {
      parts.push(fields.freq);
    }
    if (fields.ssid) {
      parts.push(fields.ssid);
    }
    return parts.join(' ');
  }

  function stripPort(host) {
    const hostWithoutPort = String(host || '').split(':')[0];
    return hostWithoutPort || host || '';
  }

  function formatDebugHost(host) {
    return stripPort(host) || 'n/a';
  }

  function sanitizeDeviceLabel(label) {
    return String(label || '')
      .trim()
      .replace(/[^\w.-]/g, '')
      .slice(0, 24);
  }

  function formatPublicDeviceId(host) {
    const configured = sanitizeDeviceLabel(getStringParam(['id', 'deviceId', 'device', 'label']));
    if (configured) {
      return configured;
    }

    const hostWithoutPort = stripPort(host);
    const match = hostWithoutPort.match(/^192\.168\.11\.(\d+)$/);
    if (match) {
      return `FPV-${match[1].padStart(2, '0')}`;
    }

    const firstLabel = hostWithoutPort.split('.')[0];
    const namedMatch = firstLabel.match(/^momo-fpv-(\d+)$/i);
    if (namedMatch) {
      return `FPV-${namedMatch[1].padStart(2, '0')}`;
    }

    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostWithoutPort) || hostWithoutPort.includes(':')) {
      return 'FPV';
    }

    if (hostWithoutPort.includes('.')) {
      return sanitizeDeviceLabel(firstLabel) || 'FPV';
    }

    return sanitizeDeviceLabel(hostWithoutPort) || 'FPV';
  }

  function updateHostUi(host) {
    const hostHint = host || lastTelemetryHostHint || getEndpointHostName();
    lastTelemetryHostHint = hostHint;
    renderPilotIdentity();
    setText(endpointHostState, formatDebugHost(hostHint));
  }

  function applyTelemetry(message, source = 'datachannel') {
    lastTelemetry = message;

    const arrivalMs = performance.now();
    const telemetryResult = telemetryTracker?.ingest(message, arrivalMs);
    if (telemetryResult?.accepted) {
      imuDriveCalibration.ingest(telemetryResult.payload, arrivalMs);
      if (LOCAL_DUMMY_PLUG) window.MomoGridReturnDriveUi?.ingest(telemetryResult.payload, arrivalMs);
      latestMotion = motionExtractor?.ingest(telemetryResult.payload, arrivalMs) || latestMotion;
      if (telemetryResult.payload.k === 'e') {
        const stream = telemetryTracker.getSnapshot(arrivalMs).streams.find(s => s.src === 'imu0');
        const preview = window.FpvFfbBridge?.createImpactPreviewV1?.(
          telemetryResult.payload, stream, RACE_CAR_ID || raceState.carId,
          ffbOutputEnabled && rcDriveEnabled && imuDriveCalibration.snapshot().imuEffectsEnabled, arrivalMs,
        );
        if (preview) ffbClient?.previewVehicleImpact?.({
          ...preview, preset: activeFfbPreset, directionSign: FFB_DIRECTION_SIGN,
        });
      }
    }
    updateTelemetryUi();
    if (window.fpvCpuShadowCapture?.running === true) {
      dispatchShadowCaptureEvent('telemetry', {
        arrival_ms: arrivalMs,
        source,
        status: telemetryResult?.status || 'legacy_module_missing',
        accepted: telemetryResult?.accepted === true,
        sequence_status: telemetryResult?.sequenceStatus || null,
        reason: telemetryResult?.reason || null,
        raw_message: typeof message === 'string' ? message : null,
        payload: telemetryResult?.payload || null,
        transport_generation: transportGeneration,
        data_channel: source === 'datachannel'
          ? snapshotDataChannelForCapture(
            usesRelayTransport() ? telemetryChannel : dataChannel,
          )
          : null,
      });
    }
    return telemetryResult || { status: 'legacy_module_missing', accepted: false };
  }

  function showCursorAndScheduleHide() {
    if (!AUTO_HIDE_CURSOR) return;
    document.body.classList.remove('cursor-idle');
    if (cursorHideTimer) window.clearTimeout(cursorHideTimer);
    cursorHideTimer = window.setTimeout(() => {
      document.body.classList.add('cursor-idle');
      cursorHideTimer = 0;
    }, CURSOR_IDLE_MS);
  }

  function initializeCursorAutoHide() {
    if (!AUTO_HIDE_CURSOR) return;
    window.addEventListener('pointermove', showCursorAndScheduleHide, { passive: true });
    window.addEventListener('pointerdown', showCursorAndScheduleHide, { passive: true });
    showCursorAndScheduleHide();
  }

  function getMotionSnapshot() {
    if (!latestMotion || !motionExtractor) return null;
    return motionExtractor.getSnapshot(latestMotion.src, performance.now());
  }

  function applyConfirmedVehicleEvent(event) {
    sendFfbState();
    const impactKind = String(event?.impactKind || '').toLowerCase();
    if (impactKind === 'collision' || impactKind === 'road_impact') {
      updateMotionEventHud(event);
    }
    if (!['collision', 'road_impact'].includes(impactKind)) return;
    if (!ffbClient || !ffbOutputEnabled || !rcDriveEnabled) return;
    const motion = getMotionSnapshot();
    const eventLateralAxis = Number(event.axis?.[1]);
    const measuredLateral = Number(motion?.motion?.lateralMps2);
    ffbClient.triggerVehicleImpact({
      eventId: event.eventId,
      impactKind,
      impactClass: String(event?.impactClass || '').toLowerCase(),
      preset: activeFfbPreset,
      lateralAxis: Number.isFinite(eventLateralAxis) ? eventLateralAxis : null,
      measuredLateralMps2: Number.isFinite(measuredLateral) ? measuredLateral : null,
      directionSign: FFB_DIRECTION_SIGN,
    });
  }

  function updateMotionUi(motion = getMotionSnapshot()) {
    updateDriveGmeter(motion);
    if (!motionState || !isDebugOsdEnabled()) return;
    if (!motion) {
      setText(motionState, 'waiting for flu_axes');
      return;
    }
    if (motion.stale) {
      setText(motionState, 'stale');
      return;
    }
    const direction = motion.motion.lateralMps2 >= 0 ? 'L' : 'R';
    const corner = `C${(motion.cornerLoad * 100).toFixed(0)} ${direction}`;
    const surface = `R${(motion.surfaceRoughness * 100).toFixed(0)}`;
    setText(motionState,
      `${corner} ${surface} a${motion.motion.lateralMps2.toFixed(1)} y${motion.motion.yawRateRadPerSec.toFixed(2)}`);
  }

  function formatGmeterValue(value) {
    return `${value >= 0 ? '+' : ''}${value.toFixed(2)}G`;
  }

  function updateDriveGmeter(motion) {
    if (!driveGmeter || !driveGmeterDot) return;
    if (driveGmeter.hidden !== !G_METER_ENABLED) driveGmeter.hidden = !G_METER_ENABLED;
    if (!G_METER_ENABLED) return;
    setText(driveGmeterScale, `${G_METER_FULL_SCALE_G.toFixed(1)}G`);
    const reading = window.FpvTelemetry.getGmeterReading(motion);
    if (reading.state !== 'active') {
      setDatasetIfChanged(driveGmeter, 'state', reading.state);
      setDatasetIfChanged(driveGmeter, 'saturated', 'false');
      setStylePropertyIfChanged(driveGmeter, '--g-x', '0px');
      setStylePropertyIfChanged(driveGmeter, '--g-y', '0px');
      const unavailable = reading.state === 'stale' ? 'G meter telemetry stale'
        : reading.state === 'uncalibrated' ? 'G meter waiting for calibrated gravity-removed acceleration'
          : 'G meter waiting for vehicle telemetry';
      setAttributeIfChanged(driveGmeter, 'aria-label', unavailable);
      setAttributeIfChanged(driveGmeter, 'title', unavailable);
      return;
    }
    const { forwardG, leftG } = reading;
    setAttributeIfChanged(driveGmeter, 'title', 'G meter: calibrated gravity-removed acceleration');
    // CSS の右・下を正とする。横 G は運転時の見た目に合わせて描画だけ左右反転する。
    const x = Math.max(-1, Math.min(1, leftG / G_METER_FULL_SCALE_G));
    const y = Math.max(-1, Math.min(1, forwardG / G_METER_FULL_SCALE_G));
    const saturated = Math.abs(forwardG) > G_METER_FULL_SCALE_G || Math.abs(leftG) > G_METER_FULL_SCALE_G;
    setDatasetIfChanged(driveGmeter, 'state', 'active');
    setDatasetIfChanged(driveGmeter, 'saturated', String(saturated));
    setStylePropertyIfChanged(driveGmeter, '--g-x', `${(x * G_METER_DOT_RADIUS_PX).toFixed(1)}px`);
    setStylePropertyIfChanged(driveGmeter, '--g-y', `${(y * G_METER_DOT_RADIUS_PX).toFixed(1)}px`);
    setAttributeIfChanged(driveGmeter,
      'aria-label',
      `G meter longitudinal ${formatGmeterValue(forwardG)}, lateral left ${formatGmeterValue(leftG)}`,
    );
  }

  function renderDamageNotification(payload) {
    if (payload?.impactKind === 'collision') {
      vehicleResourceHp?.classList.add('is-impacting');
    }
    if (!motionEventHud) return;
    const impactClass = String(payload?.impactClass || '').toLowerCase();
    if (!impactClass) return;
    const labels = {
      weak: 'Gravel',
      strong: 'Impact',
      severe: 'Crash',
    };
    if (payload?.impactKind === 'road_impact') {
      labels[impactClass] = 'Road impact';
    }
    const activeIndicator = motionEventIndicators.find((indicator) => (
      indicator.dataset.impactClass === impactClass
    ));
    motionEventIndicators.forEach((indicator) => {
      indicator.classList.toggle('is-active', indicator === activeIndicator);
    });
    motionEventHud.dataset.impactClass = impactClass;
    motionEventHud.style.setProperty('--motion-event-flash-ms', `${payload.flashMs}ms`);
    motionEventHud.classList.remove('is-flashing');
    void motionEventHud.offsetWidth;
    motionEventHud.classList.add('is-flashing');
    if (motionEventAnnouncement) {
      setText(motionEventAnnouncement, labels[impactClass] || 'Impact');
    }
  }

  function publishDamageNotification(impactClass, flashMs, sourceId = '', impactKind = 'collision') {
    const normalizedClass = ['weak', 'strong', 'severe'].includes(impactClass)
      ? impactClass
      : 'strong';
    const durationMs = Math.max(200, Number(flashMs) || 500);
    notificationController.publish({
      id: `damage:${sourceId || ++gameplayNotificationSequence}`,
      group: NOTIFICATION_GROUPS.DAMAGE,
      priority: NOTIFICATION_PRIORITIES.GAMEPLAY,
      durationMs,
      replaceGroup: true,
      payload: {
        kind: 'damage', impactClass: normalizedClass, impactKind, flashMs: durationMs,
      },
    });
  }

  function renderBoostNotification() {
    if (!vehicleResourceBoost) return;
    vehicleResourceBoost.classList.remove('is-notifying');
    void vehicleResourceBoost.offsetWidth;
    vehicleResourceBoost.classList.add('is-notifying');
  }

  function publishBoostNotification(state) {
    if (!['ready', 'active'].includes(state)) return;
    notificationController.publish({
      id: `boost:${state}:${++gameplayNotificationSequence}`,
      group: NOTIFICATION_GROUPS.BOOST,
      priority: NOTIFICATION_PRIORITIES.GAMEPLAY,
      durationMs: state === 'ready' ? 1400 : 1000,
      replaceGroup: true,
      payload: { kind: 'boost', state },
    });
  }

  function updateMotionEventHud(event) {
    const impactClass = String(event?.impactClass || '').toLowerCase();
    const eventId = String(event?.eventId || '');
    if (!impactClass || !eventId || eventId === lastMotionEventHudId) {
      return;
    }
    lastMotionEventHudId = eventId;
    const flashDurations = { weak: 220, strong: 360, severe: 560 };
    const impactKind = String(event?.impactKind || '').toLowerCase();
    const hudImpactClass = impactKind === 'road_impact' ? 'weak' : impactClass;
    const flashMs = flashDurations[hudImpactClass] || flashDurations.strong;
    publishDamageNotification(hudImpactClass, flashMs, eventId, impactKind);
  }

  function applyVehicleHealth(message) {
    const fields = String(message).trim().split(',');
    if (fields.length !== 4 || fields[0] !== 'VHS:1') return;
    const hp = Number(fields[1]);
    const speedCap = Number(fields[2]);
    const mode = String(fields[3] || '').toLowerCase();
    if (!Number.isFinite(hp) || !Number.isFinite(speedCap)
      || !['healthy', 'damaged', 'critical', 'limp'].includes(mode)) {
      return;
    }
		const previousHp = vehicleHealth?.hp;
    vehicleHealth = {
      hp: Math.max(0, Math.min(100, hp)),
      speedCap: Math.max(0, Math.min(1, speedCap)),
      mode,
    };
		updateVehicleHealthUi(Number.isFinite(previousHp) && vehicleHealth.hp < previousHp);
    sendFfbState();
  }

  function applyVehicleGameplay(message) {
		if (typeof message !== 'string' || !message.startsWith('VGS:1,')) return;
		let payload;
		try {
			payload = JSON.parse(message.slice('VGS:1,'.length));
		} catch {
			return;
		}
		const hp = Number(payload?.hp);
		const fuel = Number(payload?.fuel);
		const boost = Number(payload?.boost);
		const gear = Number(payload?.gear);
		const speedCap = Number(payload?.speedCap);
		const boostRemainingMs = Number(payload?.boostRemainingMs);
		if (![hp, fuel, boost, gear, speedCap, boostRemainingMs].every(Number.isFinite)
			|| hp < 0 || hp > 100 || fuel < 0 || fuel > 100 || boost < 0 || boost > 100
			|| !Number.isInteger(gear) || gear < 1 || gear > 5
			|| !['healthy', 'damaged', 'critical', 'limp'].includes(payload.mode)
			|| !['normal', 'low', 'empty'].includes(payload.fuelState)
			|| !['charging', 'ready', 'active'].includes(payload.boostState)) {
			return;
		}
		if (drivingModes.parsePolicy(payload) === null) return;
		const previousHp = vehicleHealth?.hp;
		const hadGameplay = vehicleGameplay !== null;
		const previousDisplayedGear = vehicleGameplay?.boostState === 'active' ? 4 : currentGear;
		const previousBoostState = vehicleGameplay?.boostState;
		vehicleGameplay = {
			...payload,
			hp,
			fuel,
			boost,
			gear,
			speedCap,
			boostRemainingMs: Math.max(0, boostRemainingMs),
			receivedAt: performance.now(),
		};
		vehicleHealth = { hp, speedCap, mode: payload.mode };
		if (gear <= getDrivingProfile().gearCount && gear !== currentGear) {
			currentGear = gear;
		}
		if (pendingDrivingMode === payload.drivingMode) {
			clearDrivingModeRequest();
			drivingModeMessage = '';
			setRcInputs(1500, 1500);
		}
		const nextDisplayedGear = vehicleGameplay.boostState === 'active' ? 4 : currentGear;
		if (hadGameplay && nextDisplayedGear !== previousDisplayedGear) {
			startCammusC5DashboardGearCue(nextDisplayedGear);
		}
		updateGearUi();
		updateVehicleHealthUi(Number.isFinite(previousHp) && hp < previousHp);
		if (getDrivingProfile().boostEnabled && previousBoostState !== payload.boostState) {
			publishBoostNotification(payload.boostState);
		}
		sendFfbState();
	}

	function setVehicleResourceLevel(fill, value) {
		const level = Math.max(0, Math.min(1, value / 100));
		setStylePropertyIfChanged(fill, '--resource-level', level.toFixed(3));
		setStylePropertyIfChanged(fill, '--resource-empty', `${((1 - level) * 100).toFixed(1)}%`);
	}

	function renderVehicleResourceRecoveryValues(hp, fuel) {
		if (Number.isFinite(hp)) {
			vehicleResourceDisplay.hp = hp;
			setVehicleResourceLevel(vehicleResourceHpFill, hp);
			setOutputValueIfChanged(vehicleResourceHpValue, Math.round(hp));
		}
		if (Number.isFinite(fuel)) {
			vehicleResourceDisplay.fuel = fuel;
			setVehicleResourceLevel(vehicleResourceFuelFill, fuel);
			if (vehicleResourceFuelValue) {
				setOutputValueIfChanged(vehicleResourceFuelValue, fuel <= 0.05 ? 'EMPTY' : Math.round(fuel));
			}
		}
	}

	function updateVehicleResourceRecoveryDisplay(targetHp, targetFuel) {
		const startHp = Number.isFinite(vehicleResourceDisplay.hp) ? vehicleResourceDisplay.hp : targetHp;
		const startFuel = Number.isFinite(vehicleResourceDisplay.fuel) ? vehicleResourceDisplay.fuel : targetFuel;
		const recovering = Boolean(vehiclePitPresence?.present)
			&& (targetHp > startHp + 0.01 || targetFuel > startFuel + 0.01);
		if (!recovering) {
			if (vehicleResourceAnimationFrame) cancelAnimationFrame(vehicleResourceAnimationFrame);
			vehicleResourceAnimationFrame = 0;
			vehicleResourceAnimation = null;
			renderVehicleResourceRecoveryValues(targetHp, targetFuel);
			return;
		}
		if (vehicleResourceAnimation
			&& Math.abs(vehicleResourceAnimation.targetHp - targetHp) < 0.01
			&& Math.abs(vehicleResourceAnimation.targetFuel - targetFuel) < 0.01) {
			return;
		}
		if (vehicleResourceAnimationFrame) cancelAnimationFrame(vehicleResourceAnimationFrame);
		vehicleResourceAnimation = {
			startedAt: performance.now(),
			startHp,
			startFuel,
			targetHp,
			targetFuel,
		};
		const animate = (now) => {
			if (!vehicleResourceAnimation) return;
			const progress = Math.min(1,
				Math.max(0, (now - vehicleResourceAnimation.startedAt) / VEHICLE_RESOURCE_RECOVERY_ANIMATION_MS));
			renderVehicleResourceRecoveryValues(
				vehicleResourceAnimation.startHp
					+ (vehicleResourceAnimation.targetHp - vehicleResourceAnimation.startHp) * progress,
				vehicleResourceAnimation.startFuel
					+ (vehicleResourceAnimation.targetFuel - vehicleResourceAnimation.startFuel) * progress,
			);
			if (progress < 1) {
				vehicleResourceAnimationFrame = requestAnimationFrame(animate);
				return;
			}
			vehicleResourceAnimation = null;
			vehicleResourceAnimationFrame = 0;
		};
		vehicleResourceAnimationFrame = requestAnimationFrame(animate);
	}

	function pitStopwatchLabelFor(pit) {
		if (pit.serviceState === 'complete') return 'PIT COMPLETE';
		if (pit.recoveryState === 'moving' || pit.recoveryState === 'waiting_stop') return 'PIT · 停止待ち';
		if (pit.recoveryState !== undefined && pit.recoveryState !== 'ready') return 'PIT · RPM確認不能';
		return pit.recoveryState === 'ready' ? 'PIT SERVICE' : 'PIT IN';
	}

	function formatPitStopwatchElapsed(elapsedMs) {
		const tenths = Math.max(0, Math.floor(elapsedMs / 100));
		const minutes = Math.floor(tenths / 600);
		const seconds = Math.floor(tenths / 10) % 60;
		return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths % 10}`;
	}

	function currentPitStopwatchElapsed(now = performance.now()) {
		if (!pitStopwatchState) return 0;
		return pitStopwatchState.baseElapsedMs + Math.max(0, now - pitStopwatchState.sampledAt);
	}

	function hidePitStopwatch() {
		pitStopwatchState = null;
		notificationController.clear('pit-stopwatch');
	}

	function renderPitStopwatch(now = performance.now()) {
		if (!notificationController.isActive('pit-stopwatch')
			|| !pitStopwatchState || !vehiclePitPresence?.present || !pitStopwatch || !pitStopwatchTime) {
			return;
		}
		pitStopwatch.dataset.state = vehiclePitPresence.serviceState === 'complete' ? 'complete' : 'servicing';
		setText(pitStopwatchLabel,
			pitStopwatchLabelFor(vehiclePitPresence));
		pitStopwatchTime.value = formatPitStopwatchElapsed(currentPitStopwatchElapsed(now));
		const wasHidden = pitStopwatch.hidden;
		pitStopwatch.hidden = false;
		if (wasHidden) scheduleRaceBattleLayout();
	}

	function syncPitStopwatch(payload) {
		if (!payload.present) {
			hidePitStopwatch();
			return;
		}
		const entryId = typeof payload.entryId === 'string' ? payload.entryId.trim() : '';
		const enteredAtUnixMs = Number(payload.enteredAtUnixMs);
		if (!entryId || !Number.isInteger(enteredAtUnixMs) || enteredAtUnixMs <= 0) {
			hidePitStopwatch();
			return;
		}
		const now = performance.now();
		const relayServerTimeMs = Number(payload.serverTimeMs);
		const elapsedAtReceipt = Number.isInteger(relayServerTimeMs) && relayServerTimeMs >= enteredAtUnixMs
			? relayServerTimeMs - enteredAtUnixMs
			: Math.max(0, Date.now() - enteredAtUnixMs);
		if (pitStopwatchState?.entryId === entryId) {
			pitStopwatchState.baseElapsedMs = Math.max(
				currentPitStopwatchElapsed(now),
				elapsedAtReceipt,
			);
			pitStopwatchState.sampledAt = now;
		} else {
			pitStopwatchState = { entryId, baseElapsedMs: elapsedAtReceipt, sampledAt: now };
		}
		notificationController.publish({
			id: 'pit-stopwatch',
			group: NOTIFICATION_GROUPS.PIT,
			priority: NOTIFICATION_PRIORITIES.PIT,
			persistent: true,
			payload: { kind: 'pit' },
		});
	}

	function applyPitPresence(message) {
		if (typeof message !== 'string' || !message.startsWith('PIT:1,')) return;
		let payload;
		try {
			payload = JSON.parse(message.slice('PIT:1,'.length));
		} catch {
			return;
		}
		if (typeof payload?.present !== 'boolean'
			|| !['outside', 'servicing', 'complete'].includes(payload.serviceState)) {
			return;
		}
		if (payload.recoveryState !== undefined
			&& (!['outside', 'rpm_unknown', 'rpm_invalid', 'rpm_stale', 'moving', 'waiting_stop', 'ready'].includes(payload.recoveryState)
				|| payload.present === (payload.recoveryState === 'outside'))) return;
		const expectedCarId = RACE_CAR_ID || raceState.carId || '';
		if (expectedCarId && payload.carId && payload.carId !== expectedCarId) return;
		vehiclePitPresence = payload;
		syncPitStopwatch(payload);
		if (vehicleResourceHud) {
			vehicleResourceHud.dataset.pitState = payload.present ? payload.serviceState : 'outside';
		}
	}

	function syncVehicleResourceVisibility() {
		const visible = {
			hp: vehicleGameplay?.damageEnabled === true,
			fuel: vehicleGameplay?.fuelConsumptionEnabled === true,
			boost: vehicleGameplay?.boostEnabled === true && getDrivingProfile().boostEnabled,
		};
		let count = 0;
		let changed = false;
		for (const [element, enabled] of [[vehicleResourceHp, visible.hp], [vehicleResourceFuel, visible.fuel], [vehicleResourceBoost, visible.boost]]) {
			if (enabled) count++;
			if (element && element.hidden !== !enabled) {
				element.hidden = !enabled;
				changed = true;
			}
		}
		if (vehicleResourceHud) {
			if (vehicleResourceHud.hidden !== (count === 0)) {
				vehicleResourceHud.hidden = count === 0;
				changed = true;
			}
			setDatasetIfChanged(vehicleResourceHud, 'resourceCount', String(count));
		}
		if (changed) scheduleVehicleResourceLayout();
		if (count === 0) {
			if (vehicleResourceAnimationFrame) cancelAnimationFrame(vehicleResourceAnimationFrame);
			vehicleResourceAnimationFrame = 0;
			vehicleResourceAnimation = null;
		}
		return visible;
	}

	function updateVehicleHealthUi(impact = false) {
		if (!vehicleHealth || !vehicleResourceHud || !vehicleResourceHp) return;
		const visible = syncVehicleResourceVisibility();
		if (!visible.hp && !visible.fuel && !visible.boost) return;
		setDatasetIfChanged(vehicleResourceHp, 'state', vehicleHealth.mode);
		setText(vehicleResourceHpStatus, {
			healthy: 'OK',
			damaged: 'WARN',
			critical: 'CRIT',
			limp: 'LIMP',
		}[vehicleHealth.mode] || 'N/A');
		if (impact && visible.hp) {
			const impactClass = vehicleHealth.mode === 'limp'
				? 'severe'
				: vehicleHealth.mode === 'critical' ? 'strong' : 'weak';
			publishDamageNotification(impactClass, 700);
		}

		setDatasetIfChanged(vehicleResourceFuel, 'state', vehicleGameplay.fuelState);
		updateVehicleResourceRecoveryDisplay(vehicleHealth.hp, vehicleGameplay.fuel);
		setDatasetIfChanged(vehicleResourceBoost, 'state', vehicleGameplay.boostState);
		setVehicleResourceLevel(vehicleResourceBoostFill, vehicleGameplay.boost);
		if (vehicleResourceBoostValue) {
			if (vehicleGameplay.boostState === 'active') {
				setOutputValueIfChanged(vehicleResourceBoostValue, `${(vehicleGameplay.boostRemainingMs / 1000).toFixed(1)}s`);
			} else if (vehicleGameplay.boostState === 'ready') {
				setOutputValueIfChanged(vehicleResourceBoostValue, 'READY');
			} else {
				setOutputValueIfChanged(vehicleResourceBoostValue, Math.round(vehicleGameplay.boost));
			}
		}
		const labels = [];
		if (visible.hp) labels.push(`Damage ${Math.round(vehicleHealth.hp)}`);
		if (visible.fuel) labels.push(`fuel ${Math.round(vehicleGameplay.fuel)}`);
		if (visible.boost) labels.push(`boost ${Math.round(vehicleGameplay.boost)}`);
		setAttributeIfChanged(vehicleResourceHud, 'aria-label', labels.join(', '));
  }

  function vehicleHealthModeForUiTest(hp) {
    if (hp <= 0) return 'limp';
    if (hp < 35) return 'critical';
    if (hp < 70) return 'damaged';
    return 'healthy';
  }

  function handleDcPong(message) {
    const parts = message.split(':');
    if (parts.length < 3) {
      return;
    }
    const seq = parts[1];
    const sentAt = pendingDcPings.get(seq);
    pendingDcPings.delete(seq);
    if (!Number.isFinite(sentAt)) {
      return;
    }
    dcRttMs = Math.max(0, performance.now() - sentAt);
    lastDcPongAt = performance.now();
    setText(dcRttState, getDcRttStatus());
  }

  function handleDownlinkMessage(message, source = 'datachannel') {
    if (handleRaceStateMessage(message)) {
      return;
    }
    if (typeof message === 'string' && message.startsWith('PONG:')) {
      handleDcPong(message);
      return;
    }
    if (typeof message === 'string' && message.startsWith('VHS:')) {
      applyVehicleHealth(message);
      return;
    }
		if (typeof message === 'string' && message.startsWith('VGS:')) {
			applyVehicleGameplay(message);
			return;
		}
		if (typeof message === 'string' && message.startsWith('PIT:')) {
			applyPitPresence(message);
			return;
		}
    if (typeof message === 'string' && message.startsWith('TEL:')) {
      applyTelemetry(message, source);
      return;
    }
    if (m5AudioPlayer?.handle(message)) {
      return;
    }
    console.log('DataChannel RX:', message);
  }

  function handleVehicleEventMessage(message) {
    if (!relayEventInbox || typeof message !== 'string') return;
    const result = relayEventInbox.ingest(message);
    const expectedCarId = RACE_CAR_ID || raceState.carId || '';
    if ((result.event && expectedCarId && result.event.carId !== expectedCarId)
        || result.events?.some((event) => expectedCarId && event.carId !== expectedCarId)) return;
    if (result.status === 'live' && result.transient && result.event) {
      applyConfirmedVehicleEvent(result.event);
    }
  }

  function clampRcValue(value, minValue = 1000, maxValue = 2000) {
    return Math.max(minValue, Math.min(maxValue, Math.round(value)));
  }

  function getThrottleGearMin() {
		const gear = vehicleGameplay?.boostState === 'active' ? 4 : currentGear;
		return RC_THROTTLE_GEAR_MIN_VALUES[gear - 1] || RC_THROTTLE_MIN;
  }

  function getThrottleGearMax() {
		const gear = vehicleGameplay?.boostState === 'active' ? 4 : currentGear;
		return RC_THROTTLE_GEAR_MAX_VALUES[gear - 1] || 1800;
  }

  function getDrivingProfile() {
    return drivingModes.parsePolicy(vehicleGameplay || { gear: 1 }) || drivingModes.profiles.normal;
  }

  function clearDrivingModeRequest() {
    pendingDrivingMode = null;
    window.clearTimeout(drivingModeRequestTimer);
    drivingModeRequestTimer = null;
  }

  function updateDrivingModeUi() {
    const profile = getDrivingProfile();
    const supported = Boolean(vehicleGameplay && drivingModes.parsePolicy(vehicleGameplay));
    const connected = driveChannel?.readyState === 'open';
    const fresh = supported && performance.now() - vehicleGameplay.receivedAt < 1500;
    for (const button of drivingModeButtons) {
      const disabled = driveRequested || rcDriveEnabled || !connected || !fresh || Boolean(pendingDrivingMode);
      if (button.disabled !== disabled) button.disabled = disabled;
      setAttributeIfChanged(button, 'aria-pressed', String(supported && button.dataset.drivingMode === profile.id));
    }
    const status = pendingDrivingMode ? 'モードを変更中…'
      : !connected ? '車両に接続すると選択できます。'
      : !supported ? 'モード切り替えにはRelayの更新が必要です。'
      : !fresh ? '車両の状態を確認中です。'
      : driveRequested || rcDriveEnabled ? `${profile.label}：変更するにはDrive OFFにしてください。`
      : drivingModeMessage || `${profile.label}：${profile.gearCount}速まで${profile.boostEnabled ? '＋ブースト' : '・ブーストなし'}。変更後は1速になります。`;
    setText(drivingModeStatus, status);
  }

  function requestDrivingMode(mode) {
    const profile = Object.hasOwn(drivingModes.profiles, mode) ? drivingModes.profiles[mode] : null;
    if (!profile || driveRequested || rcDriveEnabled || pendingDrivingMode
        || driveChannel?.readyState !== 'open' || !vehicleGameplay
        || !drivingModes.parsePolicy(vehicleGameplay)
        || performance.now() - vehicleGameplay.receivedAt >= 1500) return;
    if (getDrivingProfile().id === mode) return;
    pendingDrivingMode = mode;
    drivingModeMessage = '';
    try {
      driveChannel.send(`DRIVE_MODE:${mode}`);
      drivingModeRequestTimer = window.setTimeout(() => {
        clearDrivingModeRequest();
        drivingModeMessage = '変更を確認できませんでした。Drive OFFと接続状態を確認してください。';
        updateDrivingModeUi();
        updateDriveToggleUi();
      }, 2500);
    } catch (error) {
      clearDrivingModeRequest();
      drivingModeMessage = 'モードを送信できませんでした。接続状態を確認してください。';
      recordEvent('driving mode send failed', error.message || String(error));
    }
    updateDrivingModeUi();
    updateDriveToggleUi();
  }

  function updateGearUi() {
    updateDrivingModeUi();
    updateDriveToggleUi();
    const profile = getDrivingProfile();
    const throttleMin = getThrottleGearMin();
    const throttleMax = getThrottleGearMax();
    throttleInput.min = String(throttleMin);
    throttleInput.max = String(throttleMax);
    if (gearState) {
      gearState.textContent = `Gear ${currentGear}`;
    }
    for (const button of gearButtons) {
      const gear = Number(button.dataset.gear);
		const boostGear = profile.boostEnabled && gear === 4;
		button.hidden = gear > profile.gearCount && !boostGear;
		button.classList.toggle('gear-button-boost', boostGear);
		button.setAttribute('aria-label', boostGear ? 'Activate boost gear 4' : `Gear ${gear}`);
		button.classList.toggle('is-ready', boostGear && vehicleGameplay?.boostState === 'ready');
		button.setAttribute('aria-pressed', boostGear
			? String(vehicleGameplay?.boostState === 'active')
			: String(gear === currentGear));
    }
    updateDriveHud();
  }

  function isGamepadDriveActive() {
    return GAMEPAD_ENABLED && rcDriveEnabled && gamepadSeen && performance.now() - lastGamepadAt <= 500;
  }

  function isDriveUiVisible() {
    if (LOCAL_DUMMY_PLUG) return true;
    if (DRIVE_UI_TEST_MODE) {
      return true;
    }
    if (CONTROL_UI_MODE === 'manual') {
      return false;
    }
    if (CONTROL_UI_MODE === 'drive') {
      return true;
    }
    if (CONTROL_UI_MODE === 'test') {
      return rcDriveEnabled;
    }
    return isGamepadDriveActive();
  }

  function updateVehicleStatusClusterVisibility(
    snapshot = getCurrentEscSnapshot(),
    driveUiVisible = isDriveUiVisible(),
  ) {
    if (!vehicleTelemetryReadings) return;
    const hasEscTelemetry = Boolean(snapshot?.state?.esc);
    const hidden = !(driveUiVisible || hasEscTelemetry);
    if (vehicleTelemetryReadings.hidden !== hidden) {
      vehicleTelemetryReadings.hidden = hidden;
    }
  }

  function updateControlUiMode() {
    const driveUiVisible = isDriveUiVisible();
    const gamepadControlsActive = CONTROL_UI_MODE !== 'manual' && isGamepadDriveActive();
    const snapshot = getCurrentEscSnapshot();
    const nextModeKey = `${driveUiVisible}:${gamepadControlsActive}:${Boolean(snapshot?.state?.esc)}`;
    if (controlUiModeKey === nextModeKey) {
      return;
    }
    controlUiModeKey = nextModeKey;
    document.body.classList.toggle('drive-ui', driveUiVisible);
    document.body.classList.toggle('gamepad-controls-active', gamepadControlsActive);
    if (!driveUiVisible && !gamepadControlsActive) {
      syncVirtualJoystickFromRcInputs();
    }
    if (driveHud) {
      driveHud.hidden = !driveUiVisible;
    }
    updateVehicleStatusClusterVisibility(snapshot, driveUiVisible);
    driveHudLastRenderKey = '';
    updateDriveHud();
    updateOsdScale();
  }

  function setDriveHudLevel(element, value) {
    if (!element) {
      return;
    }
    const level = Math.max(0, Math.min(1, value));
    setStylePropertyIfChanged(element, '--drive-level', level.toFixed(3));
  }

  function updateDriveHud() {
    if (driveHudRenderFrame !== null) {
      return;
    }
    driveHudRenderFrame = window.requestAnimationFrame(renderDriveHudFrame);
  }

  function renderDriveHudFrame(now) {
    if (driveHudLastRenderedAt > 0 && now - driveHudLastRenderedAt < DRIVE_HUD_RENDER_INTERVAL_MS) {
      driveHudRenderFrame = window.requestAnimationFrame(renderDriveHudFrame);
      return;
    }
    driveHudRenderFrame = null;
    driveHudLastRenderedAt = now;
    renderDriveHud();
    if (telemetryUiDirty) {
      telemetryUiDirty = false;
      renderTelemetryUi(now);
    }
  }

  function renderDriveHud() {
    const simulated = LOCAL_DUMMY_PLUG
      ? window.MomoDummyPlugDisplay?.appliedControls(simulationHudSnapshot, Date.now()) : null;
    const inputKnown = !LOCAL_DUMMY_PLUG || Boolean(simulated);
    if (LOCAL_DUMMY_PLUG) {
      driveHudState.steering = simulated?.steering ?? 0;
      driveHudState.throttle = simulated?.throttle ?? 0;
      driveHudState.brake = simulated?.brake ?? 0;
      setDatasetIfChanged(driveHud, 'inputState', inputKnown ? 'applied' : 'unknown');
    } else if (DRIVE_UI_TEST_MODE) {
      driveHudState.steering = Math.max(-1, Math.min(1, DRIVE_UI_TEST_STEERING));
      driveHudState.throttle = Math.max(0, Math.min(1, DRIVE_UI_TEST_THROTTLE));
      driveHudState.brake = Math.max(0, Math.min(1, DRIVE_UI_TEST_BRAKE));
    }
    const steering = Math.max(-1, Math.min(1, driveHudState.steering));
    const throttle = Math.max(0, Math.min(1, driveHudState.throttle));
    const brake = Math.max(0, Math.min(1, driveHudState.brake));
    const steeringMarker = `${(50 + steering * 45).toFixed(1)}%`;
    const steeringDirection = steering < -0.01 ? 'left' : steering > 0.01 ? 'right' : 'center';
    const steeringPercent = Math.round(Math.abs(steering) * 100);
    const throttlePercent = Math.round(throttle * 100);
    const brakePercent = Math.round(brake * 100);
    const displayedGear = vehicleGameplay?.boostState === 'active' ? 4 : currentGear;
    const connected = dataChannel && dataChannel.readyState === 'open';
    const imuDrive = currentDriveCalibration();
    const renderKey = [
      inputKnown,
      driveRequested,
      rcDriveEnabled,
      imuDrive.state,
      imuDrive.reason,
      steeringMarker,
      steeringDirection,
      steeringPercent,
      throttle.toFixed(3),
      throttlePercent,
      brake.toFixed(3),
      brakePercent,
      displayedGear,
      getDrivingProfile().id,
      vehicleGameplay?.boostState || '',
      connected,
    ].join(':');
    if (driveHudLastRenderKey === renderKey) {
      return;
    }
    driveHudLastRenderKey = renderKey;
    if (driveHudMode) {
      setText(driveHudMode, LOCAL_GRID_RETURN_INPUT ? getDriveModeLabel(imuDrive)
        : LOCAL_DUMMY_PLUG ? (document.body.classList.contains('dummy-plug-grid-return') ? '手動移動 / グリッド帰還' : 'DUMMY PLUG · 適用出力') : getDriveModeLabel(imuDrive));
      setAttributeIfChanged(driveHudMode, 'aria-pressed', driveRequested ? 'true' : 'false');
    }
    renderCockpitIndicator(driveImuState, describeImuIndicator(imuDrive));
    updateFfbIndicator();
    if (driveHudSteeringMarker) {
      setStylePropertyIfChanged(driveHudSteeringMarker, 'left', steeringMarker);
    }
    if (driveHudSteeringControl) {
      setDatasetIfChanged(driveHudSteeringControl, 'direction', steeringDirection);
    }
    if (driveHudSteeringTrack) {
      setDatasetIfChanged(driveHudSteeringTrack, 'direction', steeringDirection);
    }
    if (driveHudSteering) {
      const directionLabel = steeringDirection === 'left' ? 'L' : steeringDirection === 'right' ? 'R' : 'C';
      setText(driveHudSteering, inputKnown ? `${directionLabel} ${steeringPercent}%` : '--');
    }
    setDriveHudLevel(driveHudThrottle, throttle);
    setDriveHudLevel(driveHudBrake, brake);
    if (driveHudThrottleValue) {
      setText(driveHudThrottleValue, inputKnown ? `${throttlePercent}%` : '--');
    }
    if (driveHudBrakeValue) {
      setText(driveHudBrakeValue, inputKnown ? `${brakePercent}%` : '--');
    }
		if (driveHudGear) {
      setAttributeIfChanged(driveHudGear, 'aria-label', `Throttle gear ${displayedGear}`);
    }
    for (const step of driveHudGearSteps) {
      const gear = Number(step.dataset.gear);
			const boostGear = getDrivingProfile().boostEnabled && gear === 4;
			const available = gear <= getDrivingProfile().gearCount || boostGear;
      setClassStateIfChanged(step, 'drive-gear-boost', boostGear);
      const hidden = !available;
      if (step.hidden !== hidden) step.hidden = hidden;
      setClassStateIfChanged(step, 'is-ready', boostGear && vehicleGameplay?.boostState === 'ready');
      setClassStateIfChanged(step, 'is-active', available && gear === displayedGear);
      setAttributeIfChanged(step, 'aria-current', available && gear === displayedGear ? 'true' : 'false');
    }
    if (driveHudConnection) {
      setText(driveHudConnection, connected ? 'DISCONNECT' : 'DISCONNECTED');
      setDatasetIfChanged(driveHudConnection, 'active', connected ? 'true' : 'false');
    }
  }

  function setThrottleGear(gear) {
		if (pendingDrivingMode) return;
    const action = drivingModes.gearAction(getDrivingProfile(), gear, vehicleGameplay?.boostState);
    if (action === null) return;
		if (action === 'boost') {
			requestBoostActivation();
			return;
		}
    const nextGear = action;
    if (nextGear === currentGear) {
      updateGearUi();
      return;
    }
    currentGear = nextGear;
    startCammusC5DashboardGearCue(currentGear);
    updateGearUi();
    sendGearState();
    const throttle = Number(throttleInput.value);
    const limitedThrottle = clampRcAxisValue('throttle', throttle);
    if (limitedThrottle !== throttle) {
      throttleInput.value = String(limitedThrottle);
      syncCommandFromSliders();
      if (rcDriveEnabled) {
        sendCurrentRcCommand();
      }
    } else {
      syncCommandFromSliders();
    }
    recordEvent('gear', String(currentGear));
  }

	function requestBoostActivation() {
		if (!getDrivingProfile().boostEnabled || pendingDrivingMode
      || currentGear !== RC_GEAR_COUNT || vehicleGameplay?.boostState !== 'ready'
			|| !driveChannel || driveChannel.readyState !== 'open') {
			recordEvent('boost', 'unavailable');
			return false;
		}
		try {
			driveChannel.send('BOOST:ACTIVATE');
			recordEvent('boost', 'requested');
			return true;
		} catch (error) {
			recordEvent('boost send failed', error.message || String(error));
			return false;
		}
	}

  function applyNeutralDeadband(value, deadbandUs) {
    const pulse = clampRcValue(value);
    return Math.abs(pulse - 1500) <= deadbandUs ? 1500 : pulse;
  }

  function clampRcAxisValue(axis, value) {
    if (axis === 'throttle') {
      const pulse = applyNeutralDeadband(value, RC_THROTTLE_NEUTRAL_DEADBAND_US);
      const minValue = pulse < 1500 ? getThrottleGearMin() : RC_THROTTLE_MIN;
      const maxValue = pulse > 1500 ? getThrottleGearMax() : 2000;
      return clampRcValue(pulse, minValue, maxValue);
    }
    return clampRcValue(applyNeutralDeadband(value, RC_STEERING_NEUTRAL_DEADBAND_US));
  }

  function cancelThrottleBrake() {
    if (!rcBrakeTimer) {
      return;
    }
    window.clearTimeout(rcBrakeTimer);
    rcBrakeTimer = null;
  }

  function setRcInputs(steering, throttle) {
    steeringInput.value = String(clampRcValue(steering));
    throttleInput.value = String(clampRcAxisValue('throttle', throttle));
    syncCommandFromSliders();
    updateDriveHud();
  }

  function setRcAxis(axis, value) {
    if (axis === 'steering') {
      steeringInput.value = String(clampRcAxisValue(axis, value));
    } else if (axis === 'throttle') {
      throttleInput.value = String(clampRcAxisValue(axis, value));
    }
    syncCommandFromSliders();
  }

  function setThrottleNeutral() {
    throttleInput.value = '1500';
    syncCommandFromSliders();
    if (rcDriveEnabled) {
      sendCurrentRcCommand();
    }
  }

  function startThrottleBrake() {
    cancelThrottleBrake();
    setRcAxis('throttle', RC_BRAKE_VALUE);
    if (rcDriveEnabled) {
      sendCurrentRcCommand();
    }
    rcBrakeTimer = window.setTimeout(() => {
      rcBrakeTimer = null;
      setThrottleNeutral();
    }, RC_BRAKE_DURATION_MS);
  }

  function normalizeVirtualJoystickAxis(value) {
    const deadzone = 0.055;
    const magnitude = Math.abs(value);
    if (magnitude <= deadzone) {
      return 0;
    }
    return Math.sign(value) * Math.min(1, (magnitude - deadzone) / (1 - deadzone));
  }

  function normalizeVirtualJoystickVector(x, y) {
    return {
      x: normalizeVirtualJoystickAxis(x),
      y: normalizeVirtualJoystickAxis(y),
    };
  }

  function setVirtualJoystickVisual(x, y) {
    if (!rcJoystick || !rcJoystickThumb) {
      return;
    }
    const visualX = Math.max(-1, Math.min(1, x));
    const visualY = Math.max(-1, Math.min(1, y));
    const thumbLeft = `${(50 + visualX * 34).toFixed(2)}%`;
    const thumbTop = `${(50 + visualY * 34).toFixed(2)}%`;
    const steeringPercent = Math.round(Math.abs(visualX) * 100);
    const throttlePercent = Math.round(Math.abs(visualY) * 100);
    const steeringLabel = visualX < -0.01
      ? `${steeringPercent} percent left`
      : visualX > 0.01
        ? `${steeringPercent} percent right`
        : 'center';
    const throttleLabel = visualY < -0.01
      ? `${throttlePercent} percent throttle`
      : visualY > 0.01
        ? `${throttlePercent} percent brake`
        : 'throttle neutral';
    const ariaLabel = `Steering ${steeringLabel}, ${throttleLabel}`;
    const visualKey = `${thumbLeft}:${thumbTop}:${ariaLabel}`;
    if (virtualJoystickVisualKey === visualKey) {
      return;
    }
    virtualJoystickVisualKey = visualKey;
    rcJoystickThumb.style.left = thumbLeft;
    rcJoystickThumb.style.top = thumbTop;
    rcJoystick.setAttribute('aria-label', ariaLabel);
  }

  function syncVirtualJoystickFromRcInputs() {
    if (
      activeRcJoystickPointerId !== null
      || (document.body.classList.contains('drive-ui') && !compactPilotViewport.matches)
      || document.body.classList.contains('gamepad-controls-active')
    ) {
      return;
    }
    const steeringRange = Math.max(1, Math.abs(RC_STEERING_THROW));
    const steering = (Number(steeringInput.value) - 1500) / steeringRange;
    const throttleValueUs = Number(throttleInput.value);
    const throttle = throttleValueUs >= 1500
      ? -(throttleValueUs - 1500) / Math.max(1, getThrottleGearMax() - 1500)
      : (1500 - throttleValueUs) / Math.max(1, 1500 - getThrottleGearMin());
    setVirtualJoystickVisual(steering, throttle);
  }

  function applyVirtualJoystickPointer(event) {
    if (!rcJoystick) {
      return;
    }
    const bounds = rcJoystick.getBoundingClientRect();
    const radius = Math.max(1, Math.min(bounds.width, bounds.height) * 0.42);
    const rawX = (event.clientX - (bounds.left + bounds.width / 2)) / radius;
    const rawY = (event.clientY - (bounds.top + bounds.height / 2)) / radius;
    const vector = normalizeVirtualJoystickVector(rawX, rawY);
    const steering = 1500 + vector.x * RC_STEERING_THROW;
    const throttle = vector.y <= 0
      ? 1500 + (-vector.y) * (getThrottleGearMax() - 1500)
      : 1500 - vector.y * (1500 - getThrottleGearMin());
    setRcInputs(steering, throttle);
    setVirtualJoystickVisual(vector.x, vector.y);
  }

  function onVirtualJoystickPointerDown(event) {
    if (!rcJoystick || activeRcJoystickPointerId !== null) {
      return;
    }
    event.preventDefault();
    cancelThrottleBrake();
    activeRcJoystickPointerId = event.pointerId;
    rcJoystick.dataset.active = 'true';
    rcJoystick.setPointerCapture?.(event.pointerId);
    applyVirtualJoystickPointer(event);
  }

  function onVirtualJoystickPointerMove(event) {
    if (event.pointerId !== activeRcJoystickPointerId) {
      return;
    }
    event.preventDefault();
    applyVirtualJoystickPointer(event);
  }

  function onVirtualJoystickPointerEnd(event) {
    if (event.pointerId !== activeRcJoystickPointerId) {
      return;
    }
    event.preventDefault();
    const shouldBrake = Number(throttleInput.value) > RC_BRAKE_THRESHOLD;
    activeRcJoystickPointerId = null;
    if (rcJoystick) {
      delete rcJoystick.dataset.active;
      if (event.type !== 'lostpointercapture') {
        try {
          rcJoystick.releasePointerCapture?.(event.pointerId);
        } catch (error) {
          console.debug('releasePointerCapture failed:', error);
        }
      }
    }
    steeringInput.value = '1500';
    if (shouldBrake) {
      startThrottleBrake();
      return;
    }
    throttleInput.value = '1500';
    syncCommandFromSliders();
    if (rcDriveEnabled) {
      sendCurrentRcCommand();
    }
  }

  function setNeutralCommand() {
    cancelThrottleBrake();
    setRcInputs(1500, 1500);
  }

  function sendCurrentRcCommand() {
    if (LOCAL_GRID_RETURN_INPUT) {
      if (!rcDriveEnabled) return;
      if (document.hidden || isMenuOpen()) { setDriveEnabled(false); return; }
      if (!OPERATION_TUTORIAL) {
        void window.MomoGridReturnDriveUi?.input({ steering: Number(steeringInput.value),
          throttle: Number(throttleInput.value), capturedUnixMs: Date.now() });
        return;
      }
      const sample = captureTutorialInput();
      void Promise.resolve(window.MomoGridReturnDriveUi?.input({ steering: sample.steeringPwm,
        throttle: sample.throttlePwm, capturedUnixMs: sample.capturedUnixMs })).then(accepted => {
          if (accepted && sample.identity === tutorialIdentity()
              && (!tutorialTx || sample.sequence > tutorialTx.sequence)) tutorialTx = sample;
        });
      return;
    }
    if (LOCAL_DUMMY_PLUG) return;
    const sample = OPERATION_TUTORIAL && rcDriveEnabled ? captureTutorialInput() : null;
    const sent = sendCommand(rcDriveEnabled ? buildCommand() : 'S:1500,T:1500');
    if (sample && sent) tutorialTx = sample;
  }

  function tutorialIdentity() {
    if (!rcDriveEnabled) return null;
    if (LOCAL_GRID_RETURN_INPUT) {
      const grant = window.MomoGridReturnDriveUi.snapshot().grant;
      return grant ? [grant.runId, grant.boot, grant.generation, grant.requestId, grant.sourceId, grant.mapId, grant.epoch].join(':') : null;
    }
    return [getRelayDevice(), transportGeneration, tutorialDriveSerial].join(':');
  }

  function captureTutorialInput() {
    const steeringPwm = Number(steeringInput.value), throttlePwm = Number(throttleInput.value);
    return { identity: tutorialIdentity(), sequence: ++tutorialTxSequence, capturedUnixMs: Date.now(),
      steeringPwm, throttlePwm, steering: (steeringPwm - 1500) / 500, throttle: (throttlePwm - 1500) / 500, gear: currentGear };
  }

  function readOperationTutorial() {
    const base = { driveAllowed: rcDriveEnabled && !document.hidden && !isMenuOpen(), driveRequested,
      identity: tutorialIdentity(), sample: tutorialTx };
    if (LOCAL_GRID_RETURN_INPUT) {
      const v = window.MomoGridReturnDriveUi.inputState(), a = v.control?.actuator, grant = window.MomoGridReturnDriveUi.snapshot().grant;
      const same = grant && a && a.generation === grant.generation && a.missionId === grant.requestId
        && a.authorityKind === 'manual' && v.control.state === 'manual'
        && ['sourceId', 'mapId', 'epoch'].every(k => v.position?.[k] === grant[k]);
      return { ...base, reason: window.MomoGridReturnDriveUi.snapshot().phase === 'returning' ? 'returning' : '',
        videoFresh: v.videoFresh, transportFresh: Boolean(same), evidence: 'simulated_applied', inputConfirmed: Boolean(same && tutorialTx
          && a.actualSteering === tutorialTx.steeringPwm && a.actualThrottle === tutorialTx.throttlePwm) };
    }
    const frameAt = Math.max(lastVideoFrameAt, lastDecodedFrameAt);
    return { ...base, videoFresh: remoteVideo.videoWidth > 0 && frameAt > 0 && performance.now() - frameAt < 500,
      transportFresh: isDataChannelOpen(), evidence: 'local_send', inputConfirmed: Boolean(tutorialTx) }; // No physical apply acknowledgement is claimed.
  }

  function cleanupDcPings(now) {
    for (const [seq, sentAt] of pendingDcPings) {
      if (now - sentAt > 5000) {
        pendingDcPings.delete(seq);
      }
    }
  }

  function sendDcPing() {
    if (
      isAyameSignaling()
      || !DC_PING_ENABLED
      || !isDebugOsdEnabled()
      || !dataChannel
      || dataChannel.readyState !== 'open'
    ) {
      return;
    }
    const now = performance.now();
    cleanupDcPings(now);
    dcPingSeq = (dcPingSeq + 1) % 1000000;
    const seq = String(dcPingSeq);
    pendingDcPings.set(seq, now);
    dataChannel.send(`PING:${seq}:${now.toFixed(3)}`);
  }

  function startDcPingMonitor() {
    window.setInterval(sendDcPing, DC_PING_INTERVAL_MS);
  }

  function startRcTx() {
    if (rcTxTimer) {
      return;
    }
    rcTxTimer = window.setInterval(sendCurrentRcCommand, RC_TX_INTERVAL_MS);
    sendCurrentRcCommand();
  }

  function stopRcTx() {
    if (!rcTxTimer) {
      return;
    }
    window.clearInterval(rcTxTimer);
    rcTxTimer = null;
  }

  function getActiveGamepad() {
    if (inputSetRuntime.active) return null;
    if (!GAMEPAD_ENABLED || !navigator.getGamepads) {
      return null;
    }
    const gamepad = navigator.getGamepads()[gamepadInput.index];
    return gamepad && gamepad.connected ? gamepad : null;
  }

  function setPcInputStatus(text) {
    const status = document.getElementById('pcInputStatus');
    if (status && status.textContent !== text) status.textContent = text;
    const save = document.getElementById('btnSavePcInput');
    if (save) save.disabled = (inputSetRuntime.active ? inputSetRuntime.client.state : pcInputClient.state) !== 'ready' || inputProfileSaveBusy || driveRequested;
  }

  function syncPcInputProfile() {
    if (inputSetRuntime.active) return true; // V2 has its own validated store and device resolver.
    if (!GAMEPAD_ENABLED || calibrationState) return true;
    if (pcInputClient.state === 'loading' || pcInputClient.state === 'idle') {
      inputProfileBlockedReason = 'PC共通設定を確認中…';
      setPcInputStatus(inputProfileBlockedReason);
      return false;
    }
    if (pcInputClient.state === 'error') {
      inputProfileBlockedReason = `PC共通設定エラー: ${pcInputClient.detail}`;
      setPcInputStatus(inputProfileBlockedReason);
      return false;
    }
    const pads = navigator.getGamepads?.() || [];
    // Inspect topology without parsing identities, rebuilding settings or touching the DOM each frame.
    if (inputProfileCheckGeneration === pcInputClient.generation && pads.length === inputProfilePads.length
        && inputProfilePads.every((p, i) => p.id === pads[i]?.id && p.index === pads[i]?.index
          && p.axes === pads[i]?.axes.length && p.buttons === pads[i]?.buttons.length
          && p.mapping === pads[i]?.mapping && p.connected === pads[i]?.connected)) return !inputProfileBlockedReason;
    let pad = pads[gamepadInput.index];
    if (!inputProfileExplicitIndex) {
      const connected = Array.from(pads).filter(p => p?.connected);
      pad = connected.find(p => inputProfileApi.normalizedId(p.id) === inputProfileApi.normalizedId(GAMEPAD_PROFILE.id))
        || connected.find(p => pcInputClient.profileFor(p)) || connected[0];
    }
    const selectedKey = `${pad?.id}|${pad?.index}|${pad?.axes.length}|${pad?.buttons.length}|${pad?.mapping}|${pad?.connected}`;
    const sameSelection = inputProfileCheckGeneration === pcInputClient.generation && selectedKey === inputProfileSelectedKey;
    inputProfileCheckGeneration = pcInputClient.generation;
    inputProfilePads = Array.from(pads, p => ({ id: p?.id, index: p?.index, axes: p?.axes.length,
      buttons: p?.buttons.length, mapping: p?.mapping, connected: p?.connected }));
    if (sameSelection) return !inputProfileBlockedReason;
    inputProfileSelectedKey = selectedKey;
    // Changing the selected controller neutralizes the old command. Connecting an unused pad does not.
    if (driveRequested) setDriveEnabled(false);
    inputProfileBlockedReason = '';
    if (!pad?.connected) {
      setPcInputStatus(pcInputClient.state === 'ready' ? 'PC共通設定: ハンコンのボタンを押すと照合します。'
        : `ブラウザ保存のみ: ${pcInputClient.detail}`);
      return true; // Keyboard-only operation remains available.
    }
    const shared = pcInputClient.profileFor(pad);
    if (shared) {
      Object.assign(GAMEPAD_PROFILE, inputProfileApi.apply(shared, GAMEPAD_PROFILE, pad));
      gamepadInput = readGamepadInputSettings();
      gamepadPedalIdle.throttle = gamepadInput.throttleIdle;
      gamepadPedalIdle.brake = gamepadInput.brakeIdle;
      try {
        window.localStorage.setItem(GAMEPAD_PROFILE_STORAGE_KEY, JSON.stringify(GAMEPAD_PROFILE));
        const override = Array.from(getUrlParams().keys()).some(k => /^gamepad(?:Steering|Throttle|Brake|Pedal|DriveButton$|Paddle|MenuButton$|FfbPresetButton$)/.test(k));
        setPcInputStatus(`PC共通設定を適用${override ? '（URLの入力指定を優先）' : ''}: ${pad.id}`);
      } catch (_) { setPcInputStatus(`PC共通設定を適用（ブラウザへの控えの保存は失敗）: ${pad.id}`); }
      recordEvent('PC input profile applied', shared.key);
    } else if (inputProfileApi.normalizedId(GAMEPAD_PROFILE.id) !== inputProfileApi.normalizedId(pad.id)
        || (GAMEPAD_PROFILE.inputProfileKey && GAMEPAD_PROFILE.inputProfileKey !== inputProfileApi.keyFor(pad))) {
      inputProfileBlockedReason = 'このハンコンの設定がありません。Guided Calibrationで設定してください。';
      setPcInputStatus(inputProfileBlockedReason);
    } else {
      try {
        inputProfileApi.fromMapping(GAMEPAD_PROFILE, pad);
        GAMEPAD_PROFILE.index = pad.index;
        gamepadInput = readGamepadInputSettings();
        setPcInputStatus(pcInputClient.state === 'ready'
          ? 'ブラウザ保存を使用中。「PC共通に保存」で別のRelay・車体でも使えます。'
          : `ブラウザ保存のみ: ${pcInputClient.detail}`);
      } catch (_) {
        inputProfileBlockedReason = 'ブラウザの入力設定が未完成か不正です。Guided Calibrationで設定してください。';
        setPcInputStatus(inputProfileBlockedReason);
      }
    }
    if (!inputProfileBlockedReason) {
      gamepadButtonState.clear();
      for (let index = 0; index < pad.buttons.length; index++) gamepadButtonState.set(index, getGamepadButtonPressed(pad, index));
    }
    return !inputProfileBlockedReason;
  }

  async function saveCurrentPcInput() {
    if (inputProfileSaveBusy || driveRequested || calibrationState) return;
    if (inputSetRuntime.active) {
      if (!inputSetRuntime.profile) { setPcInputStatus(inputSetRuntime.detail); return; }
      inputProfileSaveBusy = true;
      try { await inputSetRuntime.save(inputSetRuntime.profile); setPcInputStatus('入力セットをPC共通に保存しました。'); }
      catch (error) { setPcInputStatus(`保存できませんでした: ${error.message}`); }
      finally { inputProfileSaveBusy = false; }
      return;
    }
    inputProfileSaveBusy = true;
    setPcInputStatus('PC共通設定を保存中…');
    try {
      const effective = { ...GAMEPAD_PROFILE };
      for (const field of inputProfileApi.fields) effective[field] = gamepadInput[field];
      await pcInputClient.save(effective, getActiveGamepad());
      inputProfileCheckGeneration = -1;
      syncPcInputProfile();
    } catch (error) { setPcInputStatus(`保存できませんでした: ${error.message}`); }
    finally { inputProfileSaveBusy = false; document.getElementById('btnSavePcInput').disabled = pcInputClient.state !== 'ready'; }
  }

  function getFreshImuState(nowMs = performance.now()) {
    const stream = telemetryTracker?.getSnapshot(nowMs).streams
      .find((candidate) => candidate.src === imuDriveModule.IMU_SOURCE);
    if (!stream?.state || stream.stale) return null;
    return { payload: stream.state, arrivalMs: stream.lastStateAt };
  }

  function currentDriveCalibration() {
    if (!LOCAL_GRID_RETURN_INPUT) return imuDriveCalibration.snapshot();
    const value = window.MomoGridReturnDriveUi.snapshot();
    return { ...value.calibration, driveRequested: ['stopping', 'claiming', 'calibrating', 'manual'].includes(value.phase),
      driveAllowed: value.driveAllowed };
  }

  function getDriveModeLabel(snapshot = currentDriveCalibration()) {
    if (!snapshot.driveRequested) return 'DRIVE OFF';
    if (!snapshot.driveAllowed) return 'DRIVE PREPARING';
    return 'DRIVE ON';
  }

  function describeImuIndicator(snapshot) {
    const reasons = {
      telemetry_wait: 'IMUデータ待ち', telemetry_timeout: 'IMUデータ待ちがタイムアウト',
      calibration_timeout: '校正がタイムアウト', telemetry_stale: 'IMUデータの更新停止',
      telemetry_recovering: '同じ校正で通信の安定復帰を確認中', telemetry_resumed: '通信復帰・校正を継続',
      unsupported: 'IMU校正機能に未対応', capability_lost: 'IMU校正機能を確認できなくなりました',
      boot_changed: '車体が再起動しました', unstable: '姿勢が不安定', moving: '校正中に車体が動きました',
      sensor_invalid: 'センサー値が不正', timeout: '車体側の校正がタイムアウト',
      fused_value_missing: '校正済み加速度がありません', calibration_state_changed: '校正状態が変わりました',
      test_mode: '表示テストモード',
    };
    const reason = reasons[snapshot.reason] || snapshot.reason || '原因不明';
    switch (snapshot.state) {
      case 'waiting':
        return { state: 'waiting', label: 'IMU データ待ち', detail: 'Drive開始準備中：IMUデータを待っています。走行・IMU効果はまだ有効になっていません。' };
      case 'calibrating':
        return { state: 'waiting', label: 'IMU 校正中', detail: 'Drive開始準備中：IMUを校正しています。車体を静止させてください。走行はまだ有効になっていません。' };
      case 'ready':
        return { state: 'ready', label: 'IMU 正常', detail: `${snapshot.reason === 'telemetry_resumed' ? 'IMU通信が復帰し、同じ校正で効果を再開しました。' : 'IMU校正完了。IMU効果を使用できます。'}FFB出力には別途Bridge接続が必要です。` };
      case 'degraded':
        if (snapshot.recoveryAllowed) return { state: 'warning', label: snapshot.recoveryPending ? 'IMU 復帰確認中' : 'IMU 通信待ち',
          detail: `IMU効果は一時停止。走行は許可され、基本抵抗とRelayの衝撃通知は継続します。理由：${reason}。同じ校正の新鮮なデータが連続して戻れば自動復帰します。欠測中の古い加速度は使用しません。` };
        return { state: 'warning', label: 'IMU 縮退', detail: `旋回・路面・荷重のIMU効果はOFFです。走行は許可され、基本抵抗とRelayの衝撃通知は継続します。理由：${reason}。復帰には停車後、Drive OFF→ONで再校正してください。` };
      default:
        return { state: 'idle', label: 'IMU 待機', detail: 'Drive OFF：IMUの校正・効果は待機中です。正常な待機状態です。' };
    }
  }

  function handleImuDriveCalibrationChange(next, previous) {
    console.info('IMU gate changed', { ...next, previousState: previous.state });
    // IMU-only transitions must not clear held keys, restart RC TX or announce another Drive ON.
    if (next.driveRequested === previous.driveRequested && next.driveAllowed === previous.driveAllowed) {
      driveHudLastRenderKey = '';
      updateDriveHud();
      sendFfbState();
      if (next.state !== previous.state || next.reason !== previous.reason)
        recordEvent('imu drive', `${next.state}${next.reason ? ` ${next.reason}` : ''}`);
      return;
    }
    const previousEnabled = rcDriveEnabled;
    driveRequested = next.driveRequested;
    pressedControlKeys.clear();

    if (!next.driveAllowed) {
      rcDriveEnabled = false;
      stopFfbOutput();
      cancelThrottleBrake();
      setNeutralCommand();
      if (next.driveRequested && (LOCAL_GRID_RETURN_INPUT || isDataChannelOpen())) {
        startRcTx();
      } else {
        stopRcTx();
        if (isDataChannelOpen()) sendCurrentRcCommand();
      }
    } else {
      if (!previousEnabled) {
        setNeutralCommand();
        captureGamepadPedalIdle(getActiveGamepad());
        tutorialDriveSerial++; tutorialTx = null;
      }
      rcDriveEnabled = true;
      ffbOutputEnabled = FFB_ENABLED && isDataChannelOpen();
      if (LOCAL_GRID_RETURN_INPUT) startRcTx();
      else if (isDataChannelOpen()) startRcTx();
    }

    btnDrive.textContent = next.driveAllowed
      ? 'Drive On'
      : next.driveRequested ? 'Drive Preparing' : 'Drive Off';
    btnDrive.setAttribute('aria-pressed', next.driveRequested ? 'true' : 'false');
    sendDriveState();
    if (roomLease) heartbeatRoomLease();
    updateRcUi();
    updateControlUiMode();
    driveHudLastRenderKey = '';
    updateDriveHud();
    sendFfbState();
    if (next.state !== previous?.state || next.reason !== previous?.reason) {
      recordEvent('imu drive', `${next.state}${next.reason ? ` ${next.reason}` : ''}`);
    }
    if (window.fpvCpuShadowCapture?.running === true) {
      dispatchShadowCaptureEvent('drive', {
        event: 'local_state_changed',
        previous_enabled: previousEnabled,
        enabled: rcDriveEnabled,
        requested: driveRequested,
        imu_state: next.state,
        imu_reason: next.reason || null,
        changed_at_ms: performance.now(),
        command: lastRcCommand,
        transport_generation: transportGeneration,
        command_channel: snapshotDataChannelForCapture(dataChannel),
        drive_channel: snapshotDataChannelForCapture(driveChannel),
      });
    }
  }

  function setDriveEnabled(enabled, inputFrame = null) {
    if (enabled && STANDBY_RETURN && (!standbyReturn || standbyReturn.snapshot().blocked)) return;
    if (LOCAL_DUMMY_PLUG) {
      if (!enabled) void window.MomoGridReturnDriveUi?.stop('viewer_safety_stop');
      if (!enabled || !LOCAL_GRID_RETURN_INPUT) return;
    }
    if (!enabled) {
      imuDriveCalibration.stop();
      return;
    }
    if (EXPERIENCE_DEMO && !experienceSession?.canDrive()) return;
    if (pendingDrivingMode) return;
    if (inputSetSetup?.active || inputSetRuntime.loading || (inputSetRuntime.active && (!GAMEPAD_ENABLED || document.hidden))) return;
    if (inputSetRuntime.active) {
      const frame = inputFrame || inputSetRuntime.read();
      if (!frame?.ok || frame.stopRequired) { recordEvent('drive blocked', frame?.reason || 'input set changed'); return; }
    }
    if (inputProfileSaveBusy || !syncPcInputProfile()) {
      recordEvent('drive blocked', inputProfileBlockedReason || 'input profile save in progress');
      return;
    }
    if (LOCAL_GRID_RETURN_INPUT) { void window.MomoGridReturnDriveUi.start(); return; }
    const latest = getFreshImuState();
    imuDriveCalibration.start(latest?.payload || null, latest?.arrivalMs, {
      bypass: DRIVE_UI_TEST_MODE,
    });
  }

  function toggleDrive() {
    if (LOCAL_GRID_RETURN_INPUT) {
      if (driveRequested) void window.MomoGridReturnDriveUi.toggle();
      else setDriveEnabled(true);
      return;
    }
    setDriveEnabled(!driveRequested);
  }

  function sendDriveState() {
    if (LOCAL_DUMMY_PLUG) return;
    const line = rcDriveEnabled ? 'DRIVE:1' : 'DRIVE:0';
    const captureRunning = window.fpvCpuShadowCapture?.running === true;
    const attemptedAtMs = captureRunning ? performance.now() : null;
    const recordAttempt = ({
      datachannelSendCalled,
      localSendAccepted,
      reason,
      error = null,
    }) => {
      if (!captureRunning) {
        return;
      }
      dispatchShadowCaptureEvent('drive', {
        event: 'drive_state_send',
        line,
        local_enabled: rcDriveEnabled,
        attempted: true,
        datachannel_send_called: datachannelSendCalled,
        local_send_accepted: localSendAccepted,
        remote_applied: null,
        reason,
        error,
        attempted_at_ms: attemptedAtMs,
        transport_generation: transportGeneration,
        command_channel: snapshotDataChannelForCapture(dataChannel),
        drive_channel: snapshotDataChannelForCapture(driveChannel),
      });
    };
    if (!isDataChannelOpen()) {
      recordAttempt({
        datachannelSendCalled: false,
        localSendAccepted: false,
        reason: 'command_datachannel_not_open',
      });
      return false;
    }
    if (!usesRelayTransport()) {
      recordAttempt({
        datachannelSendCalled: false,
        localSendAccepted: false,
        reason: 'relay_transport_disabled',
      });
      return false;
    }
    if (!driveChannel || driveChannel.readyState !== 'open') {
      recordAttempt({
        datachannelSendCalled: false,
        localSendAccepted: false,
        reason: 'drive_datachannel_not_open',
      });
      return false;
    }
    try {
      driveChannel.send(line);
      sendGearState();
      recordAttempt({
        datachannelSendCalled: true,
        localSendAccepted: true,
        reason: 'local_send_accepted',
      });
      return true;
    } catch (error) {
      recordEvent('drive state send failed', error.message || String(error));
      recordAttempt({
        datachannelSendCalled: true,
        localSendAccepted: false,
        reason: 'send_failed',
        error: error.message || String(error),
      });
      return false;
    }
  }

  function sendGearState() {
    if (!usesRelayTransport() || !driveChannel || driveChannel.readyState !== 'open') {
      return false;
    }
    try {
      driveChannel.send(`GEAR:${currentGear}`);
      return true;
    } catch (error) {
      recordEvent('gear state send failed', error.message || String(error));
      return false;
    }
  }

  function isTextEditingTarget(target) {
    if (!target) {
      return false;
    }
    const tagName = target.tagName;
    return tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT';
  }

  function getControlKey(code) {
    switch (code) {
      case 'ArrowLeft':
      case 'KeyA':
        return 'left';
      case 'ArrowRight':
      case 'KeyD':
        return 'right';
      case 'ArrowUp':
      case 'KeyW':
        return 'forward';
      case 'ArrowDown':
      case 'KeyS':
        return 'backward';
      case 'Space':
        return 'neutral';
      default:
        return '';
    }
  }

  function applyKeyboardCommand() {
    if (pressedControlKeys.has('neutral')) {
      setNeutralCommand();
      return;
    }

    const steeringOffset =
      (pressedControlKeys.has('right') ? RC_STEERING_THROW : 0) -
      (pressedControlKeys.has('left') ? RC_STEERING_THROW : 0);
    const throttleOffset =
      (pressedControlKeys.has('forward') ? RC_THROTTLE_THROW : 0) -
      (pressedControlKeys.has('backward') ? RC_THROTTLE_THROW : 0);

    if (throttleOffset !== 0) {
      cancelThrottleBrake();
    }
    setRcInputs(1500 + steeringOffset, 1500 + throttleOffset);
    experienceSession?.sample({ steering: steeringOffset / 500, throttle: throttleOffset / 500 });
  }

  function applyDeadzone(value, deadzone) {
    if (Math.abs(value) <= deadzone) {
      return 0;
    }
    const sign = value < 0 ? -1 : 1;
    return sign * ((Math.abs(value) - deadzone) / (1 - deadzone));
  }

  function getGamepadAxis(gamepad, axis, fallback = 0) {
    if (!gamepad || axis < 0 || axis >= gamepad.axes.length) {
      return fallback;
    }
    const value = Number(gamepad.axes[axis]);
    return Number.isFinite(value) ? value : fallback;
  }

  function formatRawGamepadAxes(gamepad) {
    if (!gamepad) {
      return 'raw n/a';
    }
    return `raw[${gamepad.axes.map((value, index) => `${index}:${Number(value).toFixed(2)}`).join(' ')}]`;
  }

  function getGamepadButtonPressed(gamepad, buttonIndex) {
    if (!gamepad || buttonIndex < 0 || buttonIndex >= gamepad.buttons.length) {
      return false;
    }
    const button = gamepad.buttons[buttonIndex];
    if (typeof button === 'number') {
      return button >= 0.5;
    }
    return button.pressed || button.value >= 0.5;
  }

  function getGamepadPedalValue(gamepad, axis, buttonIndex, fallback) {
    if (buttonIndex >= 0) {
      return getGamepadButtonValue(gamepad, buttonIndex, fallback);
    }
    return getGamepadAxis(gamepad, axis, fallback);
  }

  function getGamepadButtonRisingEdge(gamepad, buttonIndex) {
    const pressed = getGamepadButtonPressed(gamepad, buttonIndex);
    const previous = gamepadButtonState.get(buttonIndex) === true;
    gamepadButtonState.set(buttonIndex, pressed);
    return pressed && !previous;
  }

  function captureGamepadPedalIdle(gamepad) {
    if (!gamepad) {
      return;
    }
    if ((gamepadInput.throttleAxis >= 0 || gamepadInput.throttleButton >= 0) && !gamepadInput.throttleIdleConfigured) {
      gamepadPedalIdle.throttle = getGamepadPedalValue(
        gamepad,
        gamepadInput.throttleAxis,
        gamepadInput.throttleButton,
        gamepadPedalIdle.throttle,
      );
    }
    if ((gamepadInput.brakeAxis >= 0 || gamepadInput.brakeButton >= 0) && !gamepadInput.brakeIdleConfigured) {
      gamepadPedalIdle.brake = getGamepadPedalValue(
        gamepad,
        gamepadInput.brakeAxis,
        gamepadInput.brakeButton,
        gamepadPedalIdle.brake,
      );
    }
    recordEvent(
      'gamepad idle',
      `throttle=${gamepadPedalIdle.throttle.toFixed(3)} brake=${gamepadPedalIdle.brake.toFixed(3)}`
    );
  }

  function normalizePedalAxis(value, invert, idleValue, pressedValue) {
    const raw = invert ? -value : value;
    const idle = invert ? -idleValue : idleValue;
    const defaultPressed = idleValue >= 0 ? -1 : 1;
    const pressed = invert ? -pressedValue : pressedValue;
    const fallbackPressed = invert ? -defaultPressed : defaultPressed;
    const span = Math.abs(pressed - idle) >= 0.001
      ? pressed - idle
      : fallbackPressed - idle;
    const normalized = (raw - idle) / (Math.abs(span) >= 0.001 ? span : 1);
    return applyDeadzone(Math.max(0, Math.min(1, normalized)), gamepadInput.pedalDeadzone);
  }

  function normalizeSteeringAxis(value) {
    const raw = gamepadInput.steeringInvert ? -value : value;
    const center = gamepadInput.steeringInvert ? -gamepadInput.steeringCenter : gamepadInput.steeringCenter;
    const left = gamepadInput.steeringInvert ? -gamepadInput.steeringRight : gamepadInput.steeringLeft;
    const right = gamepadInput.steeringInvert ? -gamepadInput.steeringLeft : gamepadInput.steeringRight;
    const leftSpan = Math.max(0.001, Math.abs(center - left));
    const rightSpan = Math.max(0.001, Math.abs(right - center));
    const normalized = raw < center
      ? -Math.min(1, Math.abs(raw - center) / leftSpan)
      : Math.min(1, Math.abs(raw - center) / rightSpan);
    return Math.max(-1, Math.min(1, applyDeadzone(normalized, gamepadInput.steeringDeadzone) * gamepadInput.steeringGain));
  }

  function formatGamepadStatus(gamepad, steering, throttle, brake) {
    const ageMs = lastGamepadAt > 0 ? performance.now() - lastGamepadAt : 0;
    return `gp#${gamepad.index} s${steering.toFixed(2)} t${throttle.toFixed(2)} b${brake.toFixed(2)} idle${gamepadPedalIdle.throttle.toFixed(2)}/${gamepadPedalIdle.brake.toFixed(2)} ${Math.round(ageMs)}ms ${formatRawGamepadAxes(gamepad)}`;
  }

  function applyGamepadCommand(gamepad) {
    const rawSteering = getGamepadAxis(gamepad, gamepadInput.steeringAxis);
    const steering = normalizeSteeringAxis(rawSteering);
    const throttle = gamepadInput.throttleAxis >= 0 || gamepadInput.throttleButton >= 0
      ? normalizePedalAxis(
        getGamepadPedalValue(gamepad, gamepadInput.throttleAxis, gamepadInput.throttleButton, gamepadPedalIdle.throttle),
        gamepadInput.throttleInvert,
        gamepadPedalIdle.throttle,
        gamepadInput.throttlePressed
      )
      : 0;
    const brake = gamepadInput.brakeAxis >= 0 || gamepadInput.brakeButton >= 0
      ? normalizePedalAxis(
        getGamepadPedalValue(gamepad, gamepadInput.brakeAxis, gamepadInput.brakeButton, gamepadPedalIdle.brake),
        gamepadInput.brakeInvert,
        gamepadPedalIdle.brake,
        gamepadInput.brakePressed
      )
      : 0;

    const steeringPwm = 1500 + steering * RC_STEERING_THROW;
    const throttlePwm = brake > 0
      ? 1500 - brake * (1500 - getThrottleGearMin())
      : 1500 + throttle * (getThrottleGearMax() - 1500);

    cancelThrottleBrake();
    setRcInputs(steeringPwm, throttlePwm);
    driveHudState.steering = Math.max(
      -1,
      Math.min(1, (steeringPwm - 1500) / Math.max(1, Math.abs(RC_STEERING_THROW)))
    );
    driveHudState.throttle = throttle;
    driveHudState.brake = brake;
    lastGamepadStatus = formatGamepadStatus(gamepad, steering, throttle, brake);
  }

  function pollGamepad() {
    if (!GAMEPAD_ENABLED) {
      return;
    }
    if (inputSetSetup?.active) return;
    if (inputSetRuntime.active) {
      const frame = inputSetRuntime.read(); // Exactly one Gamepad API read for the complete set.
      if (!frame?.ok || frame.stopRequired || document.hidden) {
        if (driveRequested) setDriveEnabled(false);
        lastGamepadStatus = frame?.reason || 'input set changed / hidden';
        setPcInputStatus(lastGamepadStatus); updateControlUiMode(); return;
      }
      gamepadSeen = true; lastGamepadAt = performance.now();
      const e = frame.edges;
      if (e.ffbPresetButton) {
        const bindings = inputSetRuntime.profile.bindings;
        if (GAMEPAD_DRIVE_BUTTON_ENABLED && e.driveButton && driveRequested
            && !window.MomoInputSet.sameBinding(bindings.driveButton, bindings.ffbPresetButton)) setDriveEnabled(false);
        cycleFfbPreset(); return;
      }
      if (e.menuButton) { toggleMenu(); return; }
      if (isMenuOpen()) return;
      if (GAMEPAD_DRIVE_BUTTON_ENABLED && e.driveButton) toggleDrive();
      if (e.paddleLeftButton) setThrottleGear(currentGear - 1);
      if (e.paddleRightButton) setThrottleGear(currentGear + 1);
      const {steering, throttle, brake} = frame.values;
      if (rcDriveEnabled) {
        cancelThrottleBrake();
        setRcInputs(1500 + steering * RC_STEERING_THROW, brake > 0
          ? 1500 - brake * (1500 - getThrottleGearMin()) : 1500 + throttle * (getThrottleGearMax() - 1500));
        driveHudState.steering = steering * RC_STEERING_THROW / Math.max(1, Math.abs(RC_STEERING_THROW));
        driveHudState.throttle = throttle; driveHudState.brake = brake;
      }
      lastGamepadStatus = `set:${inputSetRuntime.profile.name} s${steering.toFixed(2)} t${throttle.toFixed(2)} b${brake.toFixed(2)}`;
      setPcInputStatus(`入力セットV2: ${inputSetRuntime.profile.name}`); updateControlUiMode(); return;
    }
    if (!syncPcInputProfile()) return;
    const gamepad = calibrationState ? getCalibrationGamepad() : getActiveGamepad();
    if (!gamepad) {
      if (gamepadSeen && performance.now() - lastGamepadAt > 500) {
        lastGamepadStatus = 'gamepad lost';
      }
      updateControlUiMode();
      return;
    }

    gamepadSeen = true;
    lastGamepadAt = performance.now();
    if (calibrationState) {
      pollCalibrationGamepad(gamepad);
      updateControlUiMode();
      return;
    }
    // Sample all edges before handling a modal so held or shared buttons cannot
    // turn into a delayed Drive/Gear/Menu action after the modal closes.
    const byIndex = new Map();
    const edge = index => {
      if (index < 0) return false;
      if (!byIndex.has(index)) byIndex.set(index, getGamepadButtonRisingEdge(gamepad, index));
      return byIndex.get(index);
    };
    const e = { menu: edge(gamepadInput.menuButton), drive: edge(gamepadInput.driveButton),
      left: edge(gamepadInput.paddleLeftButton), right: edge(gamepadInput.paddleRightButton), ffb: edge(gamepadInput.ffbPresetButton) };
    if (e.ffb) {
      if (GAMEPAD_DRIVE_BUTTON_ENABLED && e.drive && driveRequested && gamepadInput.driveButton !== gamepadInput.ffbPresetButton) setDriveEnabled(false);
      cycleFfbPreset(); return;
    }
    if (e.menu) {
      toggleMenu();
      return;
    }
    if (isMenuOpen()) {
      updateControlUiMode();
      return;
    }
    if (GAMEPAD_DRIVE_BUTTON_ENABLED && e.drive) {
      toggleDrive();
    }
    if (e.left) {
      setThrottleGear(currentGear - 1);
      recordEvent('gamepad paddle', 'left');
    }
    if (e.right) {
      setThrottleGear(currentGear + 1);
      recordEvent('gamepad paddle', 'right');
    }
    if (rcDriveEnabled) {
      applyGamepadCommand(gamepad);
    } else {
      lastGamepadStatus = `gp#${gamepad.index} ready`;
    }
    updateControlUiMode();
  }

  function startGamepadPoller() {
    if (!GAMEPAD_ENABLED) {
      return;
    }
    window.setInterval(pollGamepad, RC_TX_INTERVAL_MS);
  }

  function onControlKeyDown(event) {
    if (EXPERIENCE_DEMO && event.code === 'KeyM') return;
    if (inputSetSetup?.active) return;
    if (isTextEditingTarget(event.target) || event.repeat) {
      return;
    }
    if (calibrationState) {
      const step = CALIBRATION_STEPS[calibrationState.stepIndex];
      if (event.code === 'Enter' || event.code === 'NumpadEnter') {
        event.preventDefault();
        captureCalibrationStep();
      } else if (event.code === 'KeyS') {
        event.preventDefault();
        if (step?.optional) skipCalibrationStep();
        else calibrationError.textContent = 'この工程は走行に必要なためスキップできません。';
      } else if (event.code === 'Backspace') {
        event.preventDefault();
        backCalibrationStep();
      } else if (event.code === 'Escape') {
        event.preventDefault();
        closeCalibrationWizard();
      }
      return;
    }
    if (event.code === 'KeyM') {
      event.preventDefault();
      toggleMenu();
      return;
    }
    if (event.code === 'Escape' && isMenuOpen()) {
      event.preventDefault();
      setMenuOpen(false);
      return;
    }
    if (!rcDriveEnabled || isMenuOpen()) {
      return;
    }
    if (OPERATION_TUTORIAL && LOCAL_GRID_RETURN_INPUT && ['KeyQ', 'KeyE'].includes(event.code)) {
      event.preventDefault();
      if (!event.repeat) setThrottleGear(currentGear + (event.code === 'KeyE' ? 1 : -1));
      return;
    }
    const key = getControlKey(event.code);
    if (!key) {
      return;
    }
    event.preventDefault();
    pressedControlKeys.add(key);
    applyKeyboardCommand();
  }

  function onControlKeyUp(event) {
    if (!rcDriveEnabled || isTextEditingTarget(event.target)) {
      return;
    }
    const key = getControlKey(event.code);
    if (!key) {
      return;
    }
    event.preventDefault();
    pressedControlKeys.delete(key);
    applyKeyboardCommand();
  }

  function clearReconnectTimer() {
    if (!reconnectTimer) {
      return;
    }
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
    reconnectAfter = 0;
  }

  function isConnectionActive() {
    return Boolean(ws || peerConnection || reconnectTimer);
  }

  function isDataChannelOpen() {
    return Boolean(dataChannel && dataChannel.readyState === 'open');
  }

  function roomLockActive() {
    return ROOM_LOCK_ENABLED && isAyameSignaling() && Boolean(ROOM_LOCK_URL) && Boolean(AYAME_ROOM_ID);
  }

  function roomLockEndpoint(suffix = '') {
    const room = encodeURIComponent(AYAME_ROOM_ID);
    return `${ROOM_LOCK_URL}/rooms/${room}${suffix}`;
  }

  function getRoomLeaseToken() {
    return roomLease?.token || '';
  }

  function loadStoredRoomLease() {
    if (!roomLockActive()) return null;
    try {
      const raw = window.sessionStorage?.getItem(ROOM_LEASE_STORAGE_KEY);
      const stored = raw ? JSON.parse(raw) : null;
      const valid = stored && stored.schemaVersion === 1
        && stored.lockUrl === ROOM_LOCK_URL
        && stored.roomId === AYAME_ROOM_ID
        && stored.clientId === AYAME_CLIENT_ID
        && typeof stored.token === 'string' && stored.token.length > 0
        && Number(stored.expiresAt) > Date.now() / 1000;
      if (valid) return stored;
      window.sessionStorage?.removeItem(ROOM_LEASE_STORAGE_KEY);
    } catch (_) {
    }
    return null;
  }

  function persistRoomLease() {
    if (!roomLease?.token) return;
    try {
      window.sessionStorage?.setItem(ROOM_LEASE_STORAGE_KEY, JSON.stringify({
        schemaVersion: 1,
        lockUrl: ROOM_LOCK_URL,
        roomId: AYAME_ROOM_ID,
        clientId: AYAME_CLIENT_ID,
        token: roomLease.token,
        authenticated: roomLease.authenticated === true,
        createdAt: roomLease.createdAt,
        updatedAt: roomLease.updatedAt,
        expiresAt: roomLease.expiresAt,
        ttlSec: roomLease.ttlSec || ROOM_LOCK_TTL_SEC,
      }));
    } catch (_) {
    }
  }

  function clearStoredRoomLease() {
    try {
      window.sessionStorage?.removeItem(ROOM_LEASE_STORAGE_KEY);
    } catch (_) {
    }
  }

  function markRoomLeaseAuthenticated() {
    if (!roomLease) return;
    roomLease.authenticated = true;
    persistRoomLease();
  }

  function getAyameAuthnMetadata() {
    const metadata = { role: 'pilot' };
    if (roomLease?.authenticated && getRoomLeaseToken()) {
      metadata.leaseToken = getRoomLeaseToken();
    } else if (pilotSessionTicket) {
      metadata.pilotTicket = pilotSessionTicket;
    } else if (getRoomLeaseToken()) {
      metadata.leaseToken = getRoomLeaseToken();
    }
    return metadata;
  }

  function clearPilotSessionTicket() {
    if (!pilotSessionTicket) return;
    pilotSessionTicket = '';
    const url = new URL(window.location.href);
    url.searchParams.delete('pilotTicket');
    url.searchParams.delete('sessionTicket');
    if (url.hash.length > 1) {
      const hashParams = new URLSearchParams(url.hash.slice(1));
      hashParams.delete('pilotTicket');
      hashParams.delete('sessionTicket');
      const nextHash = hashParams.toString();
      url.hash = nextHash ? `#${nextHash}` : '';
    }
    window.history.replaceState(null, '', url.toString());
  }

  function isRoomLockedByOther() {
    if (!roomLockActive() || !roomLockStatus || roomLease) {
      return false;
    }
    const holder = roomLockStatus.lease;
    return Boolean(roomLockStatus.locked && holder?.clientId && holder.clientId !== AYAME_CLIENT_ID);
  }

  async function fetchRoomLockJson(url, options = {}) {
    const response = await fetch(url, {
      cache: 'no-store',
      ...options,
      headers: {
        ...(options.headers || {}),
      },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      const error = new Error(payload.error || `HTTP ${response.status}`);
      error.payload = payload;
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  async function refreshRoomLockStatus() {
    if (!roomLockActive()) {
      return;
    }
    if (isDataChannelOpen()) {
      if (!roomLease && !roomLockBusy) {
        recordEvent('room lease recover', 'active connection');
        acquireRoomLease();
      }
      return;
    }
    if (isConnectionActive()) {
      return;
    }
    try {
      roomLockStatus = await fetchRoomLockJson(roomLockEndpoint());
      if (isRoomLockedByOther()) {
        const holder = roomLockStatus.lease?.clientId || 'other';
        recordEvent('room busy', holder);
      }
    } catch (error) {
      roomLockStatus = { ok: false, locked: false, error: error.message || String(error) };
      recordEvent('room lock status failed', roomLockStatus.error);
    } finally {
      updateUiState();
    }
  }

  function startRoomLockStatusMonitor() {
    if (!roomLockActive() || roomLockStatusTimer) {
      return;
    }
    refreshRoomLockStatus();
    roomLockStatusTimer = window.setInterval(refreshRoomLockStatus, ROOM_LOCK_POLL_MS);
  }

  function stopRoomLockHeartbeat() {
    if (!roomLockHeartbeatTimer) {
      return;
    }
    window.clearInterval(roomLockHeartbeatTimer);
    roomLockHeartbeatTimer = null;
  }

  function clearRoomLease(reason) {
    const hadLease = Boolean(roomLease);
    stopRoomLockHeartbeat();
    roomLease = null;
    clearStoredRoomLease();
    roomLockHeartbeatFailures = 0;
    if (hadLease) recordEvent('room lease cleared', reason);
  }

  async function heartbeatRoomLease() {
    if (!roomLockActive() || !roomLease) {
      return false;
    }
    const leaseToken = getRoomLeaseToken();
    try {
      const payload = await fetchRoomLockJson(roomLockEndpoint('/heartbeat'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: AYAME_CLIENT_ID,
          token: leaseToken,
          ttlSec: ROOM_LOCK_TTL_SEC,
          driveEnabled: rcDriveEnabled,
        }),
      });
      if (!roomLease || getRoomLeaseToken() !== leaseToken) {
        return true;
      }
      const token = getRoomLeaseToken();
      const authenticated = roomLease.authenticated === true;
      roomLease = payload.lease ? { ...payload.lease, token, authenticated } : roomLease;
      persistRoomLease();
      roomLockStatus = payload;
      roomLockHeartbeatFailures = 0;
      return true;
    } catch (error) {
      if (!roomLease || getRoomLeaseToken() !== leaseToken) {
        return true;
      }
      recordEvent('room heartbeat failed', error.message || String(error));
      roomLockStatus = error.payload || roomLockStatus;
      roomLockHeartbeatFailures += 1;
      if (isConnectionActive()) {
        if (error.status === 409) {
          clearRoomLease('heartbeat mismatch');
          recordEvent('room lease recover', 'heartbeat mismatch');
          acquireRoomLease();
        }
        return true;
      }
      if (error.status === 409 || roomLockHeartbeatFailures >= ROOM_LOCK_HEARTBEAT_MAX_FAILURES) {
        clearRoomLease(error.message || 'heartbeat failed');
      }
      return false;
    }
  }

  function startRoomLockHeartbeat() {
    if (!roomLockActive() || roomLockHeartbeatTimer) {
      return;
    }
    const intervalMs = Math.max(3000, Math.min(10000, Math.floor((ROOM_LOCK_TTL_SEC * 1000) / 3)));
    roomLockHeartbeatTimer = window.setInterval(heartbeatRoomLease, intervalMs);
  }

  async function acquireRoomLease() {
    if (!roomLockActive()) {
      return true;
    }
    if (!roomLease) roomLease = loadStoredRoomLease();
    const resumeToken = getRoomLeaseToken();

    roomLockBusy = true;
    recordEvent('room lock', 'acquire');
    updateUiState();
    try {
      const payload = await fetchRoomLockJson(roomLockEndpoint('/lease'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: AYAME_CLIENT_ID,
          ttlSec: ROOM_LOCK_TTL_SEC,
          displayName: getStringParam(['id'], AYAME_CLIENT_ID),
          userAgent: navigator.userAgent,
          driveEnabled: rcDriveEnabled,
          ticket: pilotSessionTicket,
          leaseToken: resumeToken,
        }),
      });
      roomLease = payload.lease || null;
      persistRoomLease();
      if (roomLease?.authenticated) clearPilotSessionTicket();
      roomLockStatus = payload;
      roomLockHeartbeatFailures = 0;
      startRoomLockHeartbeat();
      recordEvent('room lock', 'acquired');
      return true;
    } catch (error) {
      if (resumeToken && (error.status === 401 || error.status === 409)) {
        clearRoomLease(error.message || 'lease resume failed');
      }
      roomLockStatus = error.payload || { ok: false, locked: true, error: error.message || String(error) };
      const holder = roomLockStatus.lease?.clientId || 'other';
      recordEvent('room lock denied', holder);
      return false;
    } finally {
      roomLockBusy = false;
      updateUiState();
    }
  }

  function releaseRoomLease(options = {}) {
    if (!roomLockActive() || !roomLease) {
      return;
    }
    const payload = {
      clientId: AYAME_CLIENT_ID,
      token: getRoomLeaseToken(),
    };
    const url = roomLockEndpoint('/release');
    stopRoomLockHeartbeat();
    roomLease = null;
    clearStoredRoomLease();
    roomLockStatus = null;

    if (options.beacon && navigator.sendBeacon) {
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      navigator.sendBeacon(url, blob);
      return;
    }
    fetchRoomLockJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).then((status) => {
      roomLockStatus = status;
      updateUiState();
    }).catch((error) => {
      recordEvent('room release failed', error.message || String(error));
    });
  }

  function preserveRoomLeaseForPageHide() {
    if (!roomLockActive() || !roomLease) return;
    const token = getRoomLeaseToken();
    stopRoomLockHeartbeat();
    roomLease.driveEnabled = false;
    persistRoomLease();
    if (!navigator.sendBeacon) return;
    const payload = {
      clientId: AYAME_CLIENT_ID,
      token,
      ttlSec: ROOM_LOCK_TTL_SEC,
      driveEnabled: false,
    };
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    navigator.sendBeacon(roomLockEndpoint('/heartbeat'), blob);
  }

  function closeTransport(options = {}) {
    const sendSignalingClose = options.sendSignalingClose === true;
    stopShadowCaptureForTransport(
      options.captureReason || 'transport_closed',
    );
    const currentWs = ws;
    const currentDataChannel = dataChannel;
    const currentTelemetryChannel = telemetryChannel;
    const currentRaceChannel = raceChannel;
		const currentRaceAudioChannel = raceAudioChannel;
    const currentDriveChannel = driveChannel;
    const currentEventsChannel = eventsChannel;
    const currentPeerConnection = peerConnection;

    if (currentWs) {
      currentWs.onopen = null;
      currentWs.onerror = null;
      currentWs.onclose = null;
      currentWs.onmessage = null;
    }
    if (currentDataChannel) {
      currentDataChannel.onopen = null;
      currentDataChannel.onclose = null;
      currentDataChannel.onmessage = null;
    }
    if (currentTelemetryChannel) {
      currentTelemetryChannel.onopen = null;
      currentTelemetryChannel.onclose = null;
      currentTelemetryChannel.onmessage = null;
    }
    if (currentRaceChannel) {
      currentRaceChannel.onopen = null;
      currentRaceChannel.onclose = null;
      currentRaceChannel.onmessage = null;
    }
		if (currentRaceAudioChannel) {
			currentRaceAudioChannel.onopen = null;
			currentRaceAudioChannel.onclose = null;
			currentRaceAudioChannel.onmessage = null;
		}
    if (currentDriveChannel) {
      currentDriveChannel.onopen = null;
      currentDriveChannel.onclose = null;
      currentDriveChannel.onmessage = null;
    }
    if (currentEventsChannel) {
      currentEventsChannel.onopen = null;
      currentEventsChannel.onclose = null;
      currentEventsChannel.onmessage = null;
    }
    if (currentPeerConnection) {
      currentPeerConnection.ontrack = null;
      currentPeerConnection.onicecandidate = null;
      currentPeerConnection.oniceconnectionstatechange = null;
      currentPeerConnection.onconnectionstatechange = null;
    }

    if (sendSignalingClose &&
        !isAyameSignaling() &&
        currentWs &&
        currentWs.readyState === WebSocket.OPEN) {
      try {
        currentWs.send(JSON.stringify({ type: 'close' }));
      } catch (_) {
      }
    }
    if (currentDataChannel) {
      try {
        currentDataChannel.close();
      } catch (_) {
      }
    }
    if (currentTelemetryChannel) {
      try {
        currentTelemetryChannel.close();
      } catch (_) {
      }
    }
    if (currentRaceChannel) {
      try {
        currentRaceChannel.close();
      } catch (_) {
      }
    }
		if (currentRaceAudioChannel) {
			try {
				currentRaceAudioChannel.close();
			} catch (_) {
			}
		}
    if (currentDriveChannel) {
      try {
        currentDriveChannel.close();
      } catch (_) {
      }
    }
    if (currentEventsChannel) {
      try {
        currentEventsChannel.close();
      } catch (_) {
      }
    }
    if (currentPeerConnection) {
      try {
        currentPeerConnection.close();
      } catch (_) {
      }
    }
    if (currentWs &&
        (currentWs.readyState === WebSocket.CONNECTING ||
         currentWs.readyState === WebSocket.OPEN)) {
      try {
        currentWs.close(1000, 'viewer closing');
      } catch (_) {
      }
    }
    dataChannel = null;
    telemetryChannel = null;
    raceChannel = null;
		raceAudioChannel = null;
    driveChannel = null;
    clearDrivingModeRequest();
    drivingModeMessage = '';
    vehicleGameplay = null;
    syncVehicleResourceVisibility();
    currentGear = 1;
    updateGearUi();
    eventsChannel = null;
    audioSender = null;
    peerConnection = null;
    ws = null;
    candidates = [];
    hasReceivedSdp = false;
    receiverMetrics.reset();
    receiverMetricsPeer = null;
    lastWebRtcStatsSnapshot = null;
    lastDecodedFrameAt = 0;
    clearReceiverMetrics();
    resetRenderFpsWindow();
    remoteVideo.pause();
    remoteVideo.srcObject = null;
		remoteRaceAudio.pause();
		remoteRaceAudio.srcObject = null;
		remoteRaceAudioPlaybackPromise = null;
		remoteRaceAudioPlaybackBlocked = '';
		remoteRaceAudioEnabled = false;
		remoteRaceAudioModes = new Set(['remote']);
		remoteRaceAudioTracker.reset();
		stopRaceAnnouncement();
		setM5AudioDucking(1, 0);
    updateUiState();
  }

  function disconnect() {
    shouldReconnect = false;
    reconnectAttempt = 0;
    reconnectReason = '';
    lastEvent = 'manual stop';
    connectedAt = 0;
    clearReconnectTimer();
    setDriveEnabled(false);
    micEnabled = false;
    stopLocalMic();
    closeTransport({
      sendSignalingClose: true,
      captureReason: 'manual_disconnect',
    });
    releaseRoomLease();
  }

  function shutdownForPageHide() {
    stopFfbOutput();
    ffbShuttingDown = true;
    ffbClient?.disconnect();
    if (ffbReconnectTimer) {
      window.clearTimeout(ffbReconnectTimer);
      ffbReconnectTimer = 0;
    }
    shouldReconnect = false;
    reconnectAttempt = 0;
    reconnectReason = '';
    lastEvent = 'page hide';
    clearReconnectTimer();
    setDriveEnabled(false);
    micEnabled = false;
    stopLocalMic();
    closeTransport({
      sendSignalingClose: true,
      captureReason: 'page_hidden',
    });
    preserveRoomLeaseForPageHide();
  }

  function scheduleReconnect(reason, options = {}) {
    const force = options.force === true;
    if (!AUTO_RECONNECT && !force) {
      recordEvent('reconnect blocked', reason);
      return;
    }
    if (!shouldReconnect || reconnectTimer) {
      return;
    }
    if (reason === 'video lost') {
      eventCounters.videoLost += 1;
    } else if (reason === 'no video') {
      eventCounters.noVideo += 1;
    } else if (reason === 'ws closed') {
      eventCounters.wsClosed += 1;
    } else if (reason === 'peer closed') {
      eventCounters.peerClosed += 1;
    } else if (reason === 'dc closed') {
      eventCounters.dcClosed += 1;
    } else if (reason === 'room full') {
      eventCounters.roomFull += 1;
    } else if (reason === 'ice failed') {
      eventCounters.iceFailed += 1;
    } else if (reason === 'pc failed') {
      eventCounters.pcFailed += 1;
    }
    lastReconnectAt = performance.now();
    lastReconnectReason = reason;
    reconnectCount += 1;
    reconnectAttempt += 1;
    reconnectReason = reason;
    const baseDelayMs = options.baseDelayMs || RECONNECT_BASE_DELAY_MS;
    const maxDelayMs = options.maxDelayMs || RECONNECT_MAX_DELAY_MS;
    const delay = Math.min(
      baseDelayMs * (2 ** Math.min(reconnectAttempt - 1, 4)),
      maxDelayMs,
    );
    reconnectAfter = performance.now() + delay;
    console.warn('Scheduling reconnect:', reason, `${delay}ms`);
    recordEvent('reconnect', `${reason} ${delay}ms ${getTransportSummary()}`);
    setDriveEnabled(false);
    closeTransport({
      sendSignalingClose: true,
      captureReason: 'transport_reconnect',
    });
    updateUiState();
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      reconnectAfter = 0;
      connect({ isAutoReconnect: true }).catch((error) => {
        recordEvent('connect failed', error.message || String(error));
        updateUiState();
      });
    }, delay);
  }

  function createWebSocketUrl() {
    const host = endpointInput.value.trim() || DEFAULT_HOST;
    const protocol = location.protocol === 'https:' ? 'wss://' : 'ws://';
    if (!isRelaySignaling()) {
      return `${protocol}${host}/ws`;
    }
    const query = new URLSearchParams({ role: 'pilot', client: 'web-pilot' });
    const device = getRelayDevice();
    if (device) {
      query.set('device', device);
    }
    return `${protocol}${host}/ws?${query}`;
  }

  function createSignalingWebSocketUrl() {
    return isAyameSignaling() ? AYAME_SIGNALING_URL : createWebSocketUrl();
  }

  function sendM5AudioSubscription(enabled = m5AudioPlayer?.snapshot().requestedEnabled === true) {
    if (!usesRelayTransport() || ws?.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'm5-audio-subscription', data: enabled ? '1' : '0' }));
  }

  function sendAyameRegister() {
    if (!AYAME_ROOM_ID) {
      lastEvent = 'ayame room missing';
      recordEvent('ayame error', 'roomId is required');
      updateUiState();
      return;
    }
    const message = {
      type: 'register',
      roomId: AYAME_ROOM_ID,
      clientId: AYAME_CLIENT_ID,
      authnMetadata: getAyameAuthnMetadata(),
    };
    if (AYAME_SIGNALING_KEY) {
      message.key = AYAME_SIGNALING_KEY;
    }
    ws.send(JSON.stringify(message));
  }

  function normalizeIceServers(iceServers) {
    if (!Array.isArray(iceServers)) {
      return [];
    }
    return iceServers
      .map((server) => {
        if (!server || !server.urls) {
          return null;
        }
        return {
          urls: server.urls,
          username: server.username,
          credential: server.credential,
        };
      })
      .filter(Boolean);
  }

  function hasTurnUrl(server) {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return urls.some((url) => {
      const normalized = String(url || '').toLowerCase();
      return normalized.startsWith('turn:') || normalized.startsWith('turns:');
    });
  }

  function configuredStunIceServers() {
    return STUN_URLS.length > 0 ? [{ urls: STUN_URLS }] : [];
  }

  function configuredTurnIceServers() {
    if (TURN_URLS.length === 0) {
      return [];
    }
    const server = { urls: TURN_URLS };
    if (TURN_USERNAME && TURN_CREDENTIAL) {
      server.username = TURN_USERNAME;
      server.credential = TURN_CREDENTIAL;
    }
    return [server];
  }

  function defaultIceServers() {
    return getBooleanParam('stun', isAyameSignaling())
      ? configuredStunIceServers()
      : [];
  }

  function resolveIceServers(iceServers) {
    const normalizedIceServers = normalizeIceServers(iceServers);
    if (ICE_MODE === 'none') {
      return [];
    }
    if (ICE_MODE === 'stun') {
      return configuredStunIceServers();
    }
    if (ICE_MODE === 'turn') {
      const configuredTurnServers = configuredTurnIceServers();
      if (configuredTurnServers.length > 0) {
        return configuredTurnServers;
      }
      return normalizedIceServers.filter(hasTurnUrl);
    }
    return normalizedIceServers.length > 0
      ? normalizedIceServers
      : defaultIceServers();
  }

  function sendSignalingDescription(description) {
    if (!ws || ws.readyState !== WebSocket.OPEN || !description) {
      return;
    }
    ws.send(JSON.stringify({
      type: description.type,
      sdp: description.sdp,
    }));
  }

  async function setOfferAndAnswer(offer) {
    const peer = createPeerConnection({ iceServers: ayameIceServers });
    peerConnection = peer;
    updateUiState();
    try {
      await peer.setRemoteDescription(offer);
      if (peer !== peerConnection) {
        return;
      }
      hasReceivedSdp = true;
      const answer = await peer.createAnswer();
      if (peer !== peerConnection) {
        return;
      }
      await peer.setLocalDescription(answer);
      if (peer !== peerConnection) {
        return;
      }
      sendSignalingDescription(peer.localDescription);
      for (const candidate of candidates) {
        addIceCandidate(candidate, peer);
      }
      candidates = [];
      updateUiState();
    } catch (error) {
      if (peer !== peerConnection) {
        return;
      }
      console.error('setOfferAndAnswer failed:', error);
      recordEvent('answer failed', error?.message || 'unknown');
    }
  }

  function getAyameRejectReason(message) {
    return String(message.reason || message.error || message.message || 'unknown');
  }

  function isRoomFullReject(message) {
    const reason = getAyameRejectReason(message).toLowerCase();
    return reason === 'full' ||
      reason === 'roomfilled' ||
      reason.includes('room full') ||
      reason.includes('roomfilled');
  }

  function isRoomLockReject(message) {
    const reason = getAyameRejectReason(message).toLowerCase();
    return reason.includes('room lock') || reason.includes('lock required');
  }

  function isPilotAuthenticationReject(message) {
    const reason = getAyameRejectReason(message).toLowerCase();
    return reason.includes('pilot ticket') || reason.includes('authentication metadata')
      || reason.includes('authenticated lease');
  }

  function handleAyameMessage(message) {
    switch (message.type) {
      case 'accept':
        ayameIceServers = normalizeIceServers(message.iceServers);
        markRoomLeaseAuthenticated();
        clearPilotSessionTicket();
        recordEvent('ayame accept', message.isExistUser ? 'peer exists' : 'waiting');
        if (message.isExistUser || typeof message.isExistUser === 'undefined') {
          makeOffer({ iceServers: ayameIceServers });
        }
        break;
      case 'offer':
        // A Relay that joins second can offer video without an SCTP transport.
        // Leave the room so the returning Pilot can offer its control channels.
        if (usesRelayTransport() && typeof message.sdp === 'string' && !/^m=application[ \t]/m.test(message.sdp)) {
          const reason = 'relay offer missing data channels';
          if (AUTO_RECONNECT) {
            scheduleReconnect(reason);
          } else {
            disconnect();
            recordEvent('offer rejected', reason);
          }
          return;
        }
        setOfferAndAnswer(new RTCSessionDescription({
          type: 'offer',
          sdp: message.sdp,
        }));
        break;
      case 'answer':
        setAnswer(new RTCSessionDescription({
          type: 'answer',
          sdp: message.sdp,
        }));
        break;
      case 'candidate': {
        const candidate = new RTCIceCandidate(message.ice);
        if (hasReceivedSdp) {
          addIceCandidate(candidate);
        } else {
          candidates.push(candidate);
        }
        break;
      }
      case 'ping':
        ws.send(JSON.stringify({ type: 'pong' }));
        break;
      case 'bye':
        recordEvent('ayame bye');
        scheduleReconnect('peer closed');
        break;
      case 'reject':
        recordEvent('ayame reject', getAyameRejectReason(message));
        if (isPilotAuthenticationReject(message)) {
          shouldReconnect = false;
          clearRoomLease(getAyameRejectReason(message));
        } else if (isRoomLockReject(message)) {
          clearRoomLease(getAyameRejectReason(message));
          scheduleReconnect('room lock lost', {
            force: true,
            baseDelayMs: 1000,
            maxDelayMs: 5000,
          });
        } else if (isRoomFullReject(message)) {
          scheduleReconnect('room full', {
            force: true,
            baseDelayMs: ROOM_FULL_RETRY_BASE_DELAY_MS,
            maxDelayMs: ROOM_FULL_RETRY_MAX_DELAY_MS,
          });
        }
        break;
      default:
        console.warn('Unknown Ayame message:', message.type);
    }
  }

  async function connect(options = {}) {
    if (DRIVE_UI_TEST_MODE) {
      shouldReconnect = false;
      recordEvent('connect blocked', 'drive UI test');
      updateUiState();
      return;
    }
    if (roomLockBusy) {
      return;
    }
    if (roomLockActive()) {
      const acquired = await acquireRoomLease();
      if (!acquired) {
        shouldReconnect = false;
        return;
      }
    }
    shouldReconnect = true;
    if (!options.isAutoReconnect) {
      reconnectAttempt = 0;
      reconnectCount = 0;
    }
    recordEvent(options.isAutoReconnect ? 'connect auto' : 'connect manual');
    reconnectReason = '';
    clearReconnectTimer();
    closeTransport({ sendSignalingClose: false });
    connectStartedAt = performance.now();
    lastVideoFrameAt = 0;
    lastDecodedFrameAt = 0;

    const wsUrl = createSignalingWebSocketUrl();
    ws = new WebSocket(wsUrl);
    updateUiState();

    ws.onopen = () => {
      console.log('WebSocket open:', wsUrl);
      lastEvent = 'ws open';
      if (isAyameSignaling()) {
        sendAyameRegister();
      } else {
        makeOffer();
        sendM5AudioSubscription();
      }
      updateUiState();
    };

    ws.onerror = (error) => {
      console.error('WebSocket error:', error);
      eventCounters.wsError += 1;
      recordEvent('ws error', error?.message || 'unknown');
      updateUiState();
    };

    ws.onclose = (event) => {
      lastWsClose = `${event.code || 0} ${event.reason || ''}`.trim();
      recordEvent('ws close', lastWsClose);
      scheduleReconnect('ws closed');
      updateUiState();
    };

    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (isAyameSignaling()) {
        handleAyameMessage(message);
        return;
      }
      switch (message.type) {
        case 'telemetry':
          if (typeof message.data === 'string') {
            handleDownlinkMessage(message.data, 'websocket');
          }
          break;
        case 'race-state':
          if (typeof message.data === 'string') {
            handleRaceStateMessage(message.data);
          }
          break;
        case 'm5-audio':
          if (typeof message.data === 'string') {
            handleDownlinkMessage(message.data, 'websocket');
          }
          break;
        case 'vehicle-event':
          if (typeof message.data === 'string') {
            handleVehicleEventMessage(message.data);
          }
          break;
        case 'answer':
          setAnswer(new RTCSessionDescription(message));
          break;
        case 'candidate': {
          const candidate = new RTCIceCandidate(message.ice);
          if (hasReceivedSdp) {
            addIceCandidate(candidate);
          } else {
            candidates.push(candidate);
          }
          break;
        }
        case 'close':
          console.log('Peer closed');
          recordEvent('peer close');
          scheduleReconnect('peer closed');
          break;
        default:
          console.warn('Unknown signaling message:', message.type);
      }
    };
  }

  function createPeerConnection(options = {}) {
    candidates = [];
    hasReceivedSdp = false;
    transportGeneration += 1;
    const generation = transportGeneration;

    const rtcConfig = {
      iceServers: resolveIceServers(options.iceServers),
    };
    if (ICE_MODE === 'turn') {
      rtcConfig.iceTransportPolicy = 'relay';
    }
    const peer = new RTCPeerConnection(rtcConfig);
    const attachDataChannel = (channel) => {
      channel.fpvTransportGeneration = generation;
      if (dataChannel && dataChannel !== channel) {
        dataChannel.onopen = null;
        dataChannel.onclose = null;
        dataChannel.onmessage = null;
      }
      dataChannel = channel;
      dataChannel.onopen = () => {
        connectedAt = performance.now();
        pendingDcPings.clear();
        dcRttMs = null;
        lastDcPongAt = 0;
        recordEvent('dc open');
        imuDriveCalibration.retryNow();
        sendDcPing();
        updateUiState();
      };
      dataChannel.onclose = () => {
        recordEvent('dc close');
        scheduleReconnect('dc closed');
        updateUiState();
      };
      dataChannel.onmessage = usesRelayTransport()
        ? () => {}
        : (event) => handleDownlinkMessage(event.data);
      if (dataChannel.readyState === 'open') {
        connectedAt = performance.now();
        pendingDcPings.clear();
        dcRttMs = null;
        lastDcPongAt = 0;
        recordEvent('dc open');
        imuDriveCalibration.retryNow();
        sendDcPing();
      }
      updateUiState();
    };

    const attachTelemetryChannel = (channel) => {
      channel.fpvTransportGeneration = generation;
      if (telemetryChannel && telemetryChannel !== channel) {
        telemetryChannel.onopen = null;
        telemetryChannel.onclose = null;
        telemetryChannel.onmessage = null;
      }
      telemetryChannel = channel;
      telemetryChannel.binaryType = 'arraybuffer';
      telemetryChannel.onopen = () => {
        recordEvent('telemetry dc open');
        updateUiState();
      };
      telemetryChannel.onclose = () => {
        recordEvent('telemetry dc close');
        scheduleReconnect('dc closed');
        updateUiState();
      };
      telemetryChannel.onmessage = (event) => handleDownlinkMessage(event.data);
      updateUiState();
    };

    const attachRaceChannel = (channel) => {
      channel.fpvTransportGeneration = generation;
      if (raceChannel && raceChannel !== channel) {
        raceChannel.onopen = null;
        raceChannel.onclose = null;
        raceChannel.onmessage = null;
      }
      raceChannel = channel;
      raceChannel.onopen = () => {
        recordEvent('race dc open');
      };
      raceChannel.onclose = () => {
        recordEvent('race dc close');
      };
      raceChannel.onmessage = (event) => handleRaceStateMessage(event.data);
    };

		const attachRaceAudioChannel = (channel) => {
			channel.fpvTransportGeneration = generation;
			if (raceAudioChannel && raceAudioChannel !== channel) {
				raceAudioChannel.onopen = null;
				raceAudioChannel.onclose = null;
				raceAudioChannel.onmessage = null;
			}
			raceAudioChannel = channel;
			raceAudioChannel.onopen = () => {
				recordEvent('race audio dc open');
				sendRaceAudioPreference();
			};
			raceAudioChannel.onclose = () => {
				remoteRaceAudioEnabled = false;
				remoteRaceAudioModes = new Set(['remote']);
				remoteRaceAudioTracker.reset();
				stopRaceAnnouncement();
				setM5AudioDucking(1, 250);
				recordEvent('race audio dc close');
			};
			raceAudioChannel.onmessage = (event) => handleRemoteRaceAudioMessage(event.data);
		};

    const attachDriveChannel = (channel) => {
      channel.fpvTransportGeneration = generation;
      if (driveChannel && driveChannel !== channel) {
        driveChannel.onopen = null;
        driveChannel.onclose = null;
        driveChannel.onmessage = null;
      }
      driveChannel = channel;
      driveChannel.onmessage = event => {
        if (STANDBY_RETURN && event.data === 'STANDBY_CAPABLE:1' && channel === driveChannel)
          channel.fpvStandbyCapable = true;
      };
      driveChannel.onopen = () => {
        recordEvent('drive dc open');
        sendDriveState();
        // The command channel can still be opening, but gear only needs momo-drive.
        sendGearState();
      };
      driveChannel.onclose = () => {
        recordEvent('drive dc close');
        scheduleReconnect('drive dc closed');
      };
      if (driveChannel.readyState === 'open') {
        recordEvent('drive dc open');
        sendDriveState();
        sendGearState();
      }
    };

    const attachEventsChannel = (channel) => {
      channel.fpvTransportGeneration = generation;
      if (eventsChannel && eventsChannel !== channel) {
        eventsChannel.onopen = null;
        eventsChannel.onclose = null;
        eventsChannel.onmessage = null;
      }
      eventsChannel = channel;
      eventsChannel.onopen = () => recordEvent('events dc open');
      eventsChannel.onclose = () => recordEvent('events dc close');
      eventsChannel.onmessage = (event) => handleVehicleEventMessage(event.data);
    };

    peer.ondatachannel = (event) => {
      if (event.channel.label === 'momo-race') {
        attachRaceChannel(event.channel);
			} else if (event.channel.label === 'momo-race-audio') {
				attachRaceAudioChannel(event.channel);
      } else if (event.channel.label === 'momo-telemetry') {
        attachTelemetryChannel(event.channel);
      } else if (event.channel.label === 'momo-drive') {
        attachDriveChannel(event.channel);
      } else if (event.channel.label === 'momo-events') {
        attachEventsChannel(event.channel);
      } else {
        attachDataChannel(event.channel);
      }
    };

    attachDataChannel(peer.createDataChannel(usesRelayTransport() ? 'momo-command' : 'serial', {
      ordered: false,
      maxRetransmits: 0,
    }));
    if (usesRelayTransport()) {
			attachRaceAudioChannel(peer.createDataChannel('momo-race-audio', {
				ordered: true,
			}));
      attachDriveChannel(peer.createDataChannel('momo-drive', {
        ordered: true,
      }));
      if (!usesWebSocketDownlink()) {
        attachTelemetryChannel(peer.createDataChannel('momo-telemetry', {
          ordered: false,
          maxRetransmits: 0,
        }));
        attachRaceChannel(peer.createDataChannel('momo-race', {
          ordered: true,
        }));
        attachEventsChannel(peer.createDataChannel('momo-events', {
          ordered: true,
        }));
      }
    }

    const mediaStream = new MediaStream();
    remoteVideo.srcObject = mediaStream;
		peer.ontrack = (event) => {
			if (event.track.kind === 'audio' && usesRelayTransport()) {
				remoteRaceAudio.srcObject = new MediaStream([event.track]);
				event.track.addEventListener?.('unmute', () => ensureRemoteRaceAudioPlayback('track unmuted'));
				ensureRemoteRaceAudioPlayback('audio track');
				return;
			}
      mediaStream.addTrack(event.track);
      remoteVideo.play().catch((error) => console.warn('video play failed:', error));
      updateUiState();
    };

    peer.onicecandidate = (event) => {
      if (!event.candidate || !ws || ws.readyState !== WebSocket.OPEN) {
        return;
      }
      ws.send(JSON.stringify({ type: 'candidate', ice: event.candidate }));
    };

    peer.oniceconnectionstatechange = () => {
      if (peer.iceConnectionState === 'connected' ||
          peer.iceConnectionState === 'completed') {
        recordEvent('ice connected', peer.iceConnectionState);
      }
      if (peer.iceConnectionState === 'failed') {
        recordEvent('ice failed');
        scheduleReconnect('ice failed');
      }
      updateUiState();
    };
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === 'failed') {
        recordEvent('pc failed');
        scheduleReconnect('pc failed');
      }
      updateUiState();
    };

    const videoTransceiver = peer.addTransceiver('video', { direction: 'recvonly' });
    preferVideoCodec(videoTransceiver, getPreferredVideoCodec());
		if (usesRelayTransport()) {
			peer.addTransceiver('audio', { direction: 'recvonly' });
		}
    if (!usesRelayTransport()) {
      const audioTransceiver = peer.addTransceiver('audio', { direction: 'sendrecv' });
      audioSender = audioTransceiver.sender;
      attachMicTrackToSender().catch((error) => {
        recordEvent('mic attach failed', error.message || String(error));
      });
    }

    return peer;
  }

  function getPreferredVideoCodec() {
    const params = getUrlParams();
    const codec = (params.get('codec') || 'h264').toLowerCase();
    if (codec === 'vp8') {
      return 'video/vp8';
    }
    if (codec === 'vp9') {
      return 'video/vp9';
    }
    return 'video/h264';
  }

  function preferVideoCodec(transceiver, mimeType) {
    if (!transceiver || typeof transceiver.setCodecPreferences !== 'function') {
      return;
    }
    if (typeof RTCRtpSender === 'undefined' || !RTCRtpSender.getCapabilities) {
      return;
    }
    const capabilities = RTCRtpSender.getCapabilities('video');
    if (!capabilities || !Array.isArray(capabilities.codecs)) {
      return;
    }
    const primaryCodecs = capabilities.codecs.filter((codec) => {
      const mime = (codec.mimeType || '').toLowerCase();
      return mime.startsWith('video/') && !/(\/rtx|\/red|\/ulpfec|\/flexfec)/.test(mime);
    });
    const selected = primaryCodecs.filter((codec) => {
      return (codec.mimeType || '').toLowerCase() === mimeType;
    });
    if (selected.length === 0) {
      return;
    }
    const others = primaryCodecs.filter((codec) => {
      return (codec.mimeType || '').toLowerCase() !== mimeType;
    });
    transceiver.setCodecPreferences(selected.concat(others));
  }

  async function makeOffer(options = {}) {
    const peer = createPeerConnection(options);
    peerConnection = peer;
    updateUiState();
    try {
      const offer = await peer.createOffer();
      if (peer !== peerConnection) {
        return;
      }
      await peer.setLocalDescription(offer);
      if (peer !== peerConnection) {
        return;
      }
      sendSignalingDescription(peer.localDescription);
    } catch (error) {
      if (peer !== peerConnection) {
        return;
      }
      console.error('makeOffer failed:', error);
    }
  }

  async function setAnswer(answer) {
    const peer = peerConnection;
    if (!peer) {
      return;
    }
    try {
      await peer.setRemoteDescription(answer);
      if (peer !== peerConnection) {
        return;
      }
      hasReceivedSdp = true;
      for (const candidate of candidates) {
        addIceCandidate(candidate, peer);
      }
      candidates = [];
      updateUiState();
    } catch (error) {
      if (peer !== peerConnection) {
        return;
      }
      console.error('setAnswer failed:', error);
    }
  }

  function addIceCandidate(candidate, targetPeer = peerConnection) {
    if (!targetPeer || targetPeer !== peerConnection) {
      return;
    }
    targetPeer.addIceCandidate(candidate).catch((error) => {
      if (targetPeer === peerConnection) {
        console.warn('addIceCandidate failed:', error);
      }
    });
  }

  function startLinkMonitor() {
    window.setInterval(() => {
      updateTimerUi();
      if (!shouldReconnect || reconnectTimer || !peerConnection) {
        return;
      }
      if (document.hidden) {
        return;
      }
      const now = performance.now();
      if (now - visibleSince < CONNECT_GRACE_MS) {
        return;
      }
      if (isVideoFrozen()) {
        if (AUTO_RECONNECT_ON_VIDEO_LOST) {
          scheduleReconnect('video lost');
        } else {
          recordEvent('video lost', 'auto reconnect disabled');
        }
        return;
      }
      const hasNoVideo =
        remoteVideo.videoWidth <= 0 &&
        connectStartedAt > 0 &&
        now - connectStartedAt > CONNECT_GRACE_MS;
      if (hasNoVideo) {
        if (AUTO_RECONNECT_ON_VIDEO_LOST) {
          scheduleReconnect('no video');
        } else {
          recordEvent('no video', 'auto reconnect disabled');
        }
      }
    }, 500);
  }

  function renderReceiverMetrics(value) {
    const labels = FpvVideoReceiverMetrics.labels(value);
    setText(netState, labels.net);
    setText(jitterState, labels.jitter);
    setText(rttState, labels.rtt);
    setText(latencyState, labels.processing);
    setText(dropState, labels.dropped);
    setText(bufferState, labels.buffer);
    setText(decodeTimeState, labels.decode);
    setText(packetLossState, labels.loss);
    setText(packetLostTotalState, labels.lostTotal);
    updateDecodedFps(value?.decodedFps ?? null);
  }

  function clearReceiverMetrics() {
    receiverMetrics.reset();
    lastWebRtcStatsSnapshot = null;
    renderReceiverMetrics(null);
  }

  async function sampleWebRtcStats() {
    const peer = peerConnection;
    if (!peer) {
      clearReceiverMetrics();
      return;
    }
    if (statsRequestPeer === peer) {
      lastWebRtcStatsSnapshot = null;
      renderReceiverMetrics(null);
      return;
    }
    if (receiverMetricsPeer !== peer) {
      clearReceiverMetrics();
      receiverMetricsPeer = peer;
    }
    statsRequestPeer = peer;
    try {
      const stats = await peer.getStats();
      if (peer !== peerConnection) return;
      const now = performance.now();
      const value = receiverMetrics.sample(stats, now);
      if (!value) {
        lastWebRtcStatsSnapshot = null;
        renderReceiverMetrics(null);
        return;
      }
      const inboundVideo = value.inbound;
      const selectedPair = value.pair;
      const metricNumber = (number) => Number.isFinite(number) ? number : null;
      lastWebRtcStatsSnapshot = {
        sampled_at_performance_ms: now,
        inbound_video: {
          bytes_received: metricNumber(inboundVideo.bytesReceived),
          packets_received: metricNumber(inboundVideo.packetsReceived),
          packets_lost: metricNumber(inboundVideo.packetsLost),
          frames_decoded: metricNumber(inboundVideo.framesDecoded),
          frames_dropped: metricNumber(inboundVideo.framesDropped),
          jitter_s: Number.isFinite(inboundVideo.jitter)
            ? inboundVideo.jitter
            : null,
          jitter_buffer_delay_s: metricNumber(inboundVideo.jitterBufferDelay),
          jitter_buffer_emitted_count: metricNumber(inboundVideo.jitterBufferEmittedCount),
          total_decode_time_s: metricNumber(inboundVideo.totalDecodeTime),
          total_processing_delay_s: metricNumber(inboundVideo.totalProcessingDelay),
        },
        selected_candidate_pair: selectedPair
          ? {
            current_round_trip_time_s: Number.isFinite(selectedPair.currentRoundTripTime)
              ? selectedPair.currentRoundTripTime
              : null,
          }
          : null,
        note: 'raw cumulative stats; not glass-to-glass latency',
      };
      if (value.framesAdvanced) lastDecodedFrameAt = now;
      renderReceiverMetrics(value);
    } catch (error) {
      if (peer === peerConnection) clearReceiverMetrics();
      throw error;
    } finally {
      if (statsRequestPeer === peer) statsRequestPeer = null;
    }
  }

  function startStatsMonitor() {
    window.setInterval(() => {
      sampleRenderFps(performance.now());
      sampleWebRtcStats().catch((error) => {
        console.warn('getStats failed:', error);
      });
    }, 1000);
  }

  function startOsdMonitor() {
    window.setInterval(() => {
      updateTimerUi();
      updateTelemetryUi();
      imuDriveCalibration.tick();
    }, OSD_UPDATE_INTERVAL_MS);
  }

  function getEndpointHostName() {
    return (endpointInput.value.trim() || DEFAULT_HOST).split(':')[0];
  }

  function isDebugOsdEnabled() {
    return document.body.classList.contains('debug-osd');
  }

  function isMenuOpen() {
    return Boolean(menuOverlay && !menuOverlay.hidden);
  }

  function updateMenuContext() {
    if (!menuContext) {
      return;
    }
    const gamepad = getCalibrationGamepad();
    const device = getRelayDevice()
      || (usesRelayTransport() ? (isAyameSignaling() ? 'RELAY VIA AYAME' : 'RELAY') : 'DIRECT');
    const input = gamepad ? `GP#${gamepad.index}` : 'NO INPUT';
    menuContext.textContent = `${device} / ${input}`;
  }

  function setMenuOpen(enabled) {
    if (!menuOverlay || !btnMenu) {
      return;
    }
    const open = Boolean(enabled);
    if (open) {
      setDriveEnabled(false);
      updateMenuContext();
    } else if (calibrationState) {
      closeCalibrationWizard();
    }
    menuOverlay.hidden = !open;
    document.body.classList.toggle('menu-open', open);
    btnMenu.setAttribute('aria-pressed', open ? 'true' : 'false');
    btnMenu.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    if (open) {
      window.requestAnimationFrame(() => btnMenuClose?.focus());
    }
  }

  function toggleMenu() {
    setMenuOpen(!isMenuOpen());
  }

  function openGarage() {
    if (!GARAGE_AVAILABLE) {
      return;
    }
    setDriveEnabled(false);
    const garageUrl = new URL('garage.html', window.location.href);
    garageUrl.searchParams.set('returnUrl', window.location.href);
    garageUrl.searchParams.set('v', PILOT_BUILD_ID);
    window.location.assign(garageUrl.toString());
  }

  function getCalibrationGamepad() {
    if (!navigator.getGamepads) {
      return null;
    }
    const gamepads = Array.from(navigator.getGamepads()).filter(Boolean);
    return gamepads.find((gamepad) => gamepad.index === gamepadInput.index && gamepad.connected)
      || gamepads.find((gamepad) => gamepad.connected)
      || null;
  }

  function getGamepadButtonValue(gamepad, buttonIndex, fallback = 0) {
    if (!gamepad || buttonIndex < 0 || buttonIndex >= gamepad.buttons.length) {
      return fallback;
    }
    const button = gamepad.buttons[buttonIndex];
    const value = typeof button === 'number' ? button : button?.value;
    return Number.isFinite(Number(value)) ? Number(value) : fallback;
  }

  function snapshotCalibrationInput(gamepad) {
    return {
      axes: Array.from(gamepad?.axes || [], (value) => Number(value) || 0),
      buttons: Array.from(gamepad?.buttons || [], (_, index) => getGamepadButtonValue(gamepad, index)),
    };
  }

  function describeCalibrationInput(snapshot) {
    if (!snapshot) {
      return 'Waiting for gamepad...';
    }
    const axes = snapshot.axes.map((value, index) => `A${index} ${value.toFixed(2)}`).join('  ');
    const pressed = snapshot.buttons
      .map((value, index) => value >= 0.5 ? `B${index}` : '')
      .filter(Boolean)
      .join(' ');
    return `${axes || 'NO AXES'} / ${pressed || 'NO BUTTON'}`;
  }

  function findCalibrationChange(base, current, options = {}) {
    return window.FpvGamepadProfiles?.findCalibrationChange?.(base, current, options) || null;
  }

  function describeCalibrationAxisDelta(base, current) {
    let candidate = null;
    for (let index = 0; index < (current?.axes.length || 0); index += 1) {
      const currentValue = current.axes[index];
      const baseValue = base?.axes[index] ?? currentValue;
      const delta = Math.abs(currentValue - baseValue);
      if (!candidate || delta > candidate.delta) {
        candidate = { index, baseValue, currentValue, delta };
      }
    }
    return candidate
      ? `A${candidate.index} center=${candidate.baseValue.toFixed(3)} current=${candidate.currentValue.toFixed(3)} delta=${candidate.delta.toFixed(3)}`
      : 'NO AXIS';
  }

  function createCalibrationMapping(gamepad) {
    const identity = window.FpvGamepadProfiles?.parseGamepadIdentity?.(gamepad.id) || {
      key: `id:${String(gamepad.id || 'unknown').toLowerCase()}`,
      vendorId: '',
      productId: '',
    };
    return {
      steeringInvert: false,
      steeringGain: 1.0,
      steeringDeadzone: 0.03,
      throttleInvert: false,
      throttleMin: 1500,
      throttleMax: 2000,
      brakeInvert: false,
      pedalDeadzone: 0.05,
      ffbEnabled: true,
      ffbPreset: 'medium',
      ffbBaseFriction: 0.28,
      ffbParkingFriction: 0.08,
      ffbBaseDamper: 0.05,
      ffbSpeedDamper: 0.15,
      ffbBridgeUrl: 'ws://127.0.0.1:24725',
      reverseMin: 1300,
      ...GAMEPAD_PROFILE,
      inputProfileKey: undefined,
      id: gamepad.id || '',
      index: gamepad.index,
      profileKey: identity.key,
      vendorId: identity.vendorId,
      productId: identity.productId,
      steeringAxis: null,
      steeringCenter: 0,
      steeringLeft: -1,
      steeringRight: 1,
      throttleAxis: null,
      throttleButton: null,
      throttleIdle: 1,
      throttlePressed: -1,
      brakeAxis: null,
      brakeButton: null,
      brakeIdle: 1,
      brakePressed: -1,
      paddleLeftButton: -1,
      paddleRightButton: -1,
      driveButton: -1,
      ffbPresetButton: -1,
      menuButton: -1,
    };
  }

  function initializeCalibrationButtonState(gamepad) {
    calibrationButtonState.clear();
    for (let index = 0; index < (gamepad?.buttons.length || 0); index += 1) {
      calibrationButtonState.set(index, getGamepadButtonValue(gamepad, index) >= 0.5);
    }
  }

  function renderCalibrationWizard() {
    if (!calibrationState || !calibrationWizard) {
      return;
    }
    const complete = calibrationState.stepIndex >= CALIBRATION_STEPS.length;
    const step = complete ? null : CALIBRATION_STEPS[calibrationState.stepIndex];
    calibrationProgress.replaceChildren(...CALIBRATION_STEPS.map((item, index) => {
      const li = document.createElement('li');
      li.dataset.index = String(index + 1).padStart(2, '0');
      li.textContent = item.title;
      li.classList.toggle('optional', Boolean(item.optional));
      li.classList.toggle('done', index < calibrationState.stepIndex);
      li.classList.toggle('active', index === calibrationState.stepIndex);
      return li;
    }));
    calibrationStepLabel.textContent = complete
      ? 'Complete'
      : `Step ${calibrationState.stepIndex + 1} / ${CALIBRATION_STEPS.length}`;
    calibrationTitle.textContent = complete ? 'CALIBRATION READY' : step.title;
    if (calibrationVisual) {
      calibrationVisual.dataset.action = complete ? 'complete' : step.visual;
      calibrationVisual.dataset.hint = complete ? 'SAVE & RELOAD' : step.visualHint;
    }
    setText(calibrationVisualKey, complete ? 'SAVE' : step.visualKey || '');
    calibrationInstruction.textContent = complete
      ? `${pcInputClient.state === 'ready' ? 'PC共通設定とブラウザに' : 'このブラウザにのみ'}保存し、Viewerを再読み込みします。Driveは再読み込み後もOFFです。`
      : step.button
        ? `${step.instruction} Sキーでもスキップできます。`
        : `${step.instruction} Record CurrentまたはEnterで記録します。`;
    btnCalibrationCapture.disabled = Boolean(step?.button);
    btnCalibrationCapture.textContent = complete
      ? 'Save & Reload'
      : step?.button ? 'Waiting for Button' : 'Record Current';
    if (btnCalibrationSkip) {
      btnCalibrationSkip.hidden = !step?.optional;
      btnCalibrationSkip.disabled = !step?.optional;
    }
    btnCalibrationBack.disabled = calibrationState.stepIndex <= 0 || complete;
    calibrationError.textContent = '';
  }

  function startCalibrationWizard() {
    if (inputSetRuntime.active) { inputSetSetup.open(); return; }
    if (inputProfileSaveBusy) return;
    const gamepad = getCalibrationGamepad();
    menuGrid.hidden = true;
    calibrationWizard.hidden = false;
    if (!gamepad) {
      calibrationState = null;
      calibrationStepLabel.textContent = 'Input required';
      calibrationTitle.textContent = 'CONNECT WHEEL';
      calibrationInstruction.textContent = '入力機器をUSB接続し、ハンドル、スティック、またはボタンを操作してからRestartを選択してください。';
      if (calibrationVisual) {
        calibrationVisual.dataset.action = 'connect';
        calibrationVisual.dataset.hint = 'CONNECT USB';
      }
      setText(calibrationVisualKey, 'USB');
      calibrationLive.textContent = 'No gamepad reported by browser';
      calibrationError.textContent = '';
      btnCalibrationCapture.disabled = true;
      if (btnCalibrationSkip) btnCalibrationSkip.hidden = true;
      btnCalibrationBack.disabled = true;
      return;
    }
    const snapshot = snapshotCalibrationInput(gamepad);
    calibrationState = {
      stepIndex: 0,
      gamepadIndex: gamepad.index,
      steeringCenterSnapshot: null,
      throttleIdleSnapshot: null,
      brakeIdleSnapshot: null,
      mapping: createCalibrationMapping(gamepad),
    };
    initializeCalibrationButtonState(gamepad);
    calibrationLive.textContent = describeCalibrationInput(snapshot);
    renderCalibrationWizard();
  }

  function closeCalibrationWizard() {
    if (inputProfileSaveBusy) return;
    calibrationState = null;
    calibrationButtonState.clear();
    if (calibrationWizard) {
      calibrationWizard.hidden = true;
    }
    if (menuGrid) {
      menuGrid.hidden = false;
    }
  }

  function advanceCalibration(gamepad) {
    calibrationState.stepIndex += 1;
    initializeCalibrationButtonState(gamepad);
    renderCalibrationWizard();
  }

  function backCalibrationStep() {
    if (inputProfileSaveBusy) return;
    if (!calibrationState || calibrationState.stepIndex <= 0
      || calibrationState.stepIndex >= CALIBRATION_STEPS.length) {
      return;
    }
    calibrationState.stepIndex -= 1;
    initializeCalibrationButtonState(getCalibrationGamepad());
    renderCalibrationWizard();
  }

  function setCalibrationPedal(mapping, prefix, change, idleSnapshot, currentSnapshot) {
    const axisKey = `${prefix}Axis`;
    const buttonKey = `${prefix}Button`;
    const idleKey = `${prefix}Idle`;
    const pressedKey = `${prefix}Pressed`;
    mapping[axisKey] = change.type === 'axis' ? change.index : null;
    mapping[buttonKey] = change.type === 'button' ? change.index : null;
    mapping[idleKey] = change.type === 'axis'
      ? idleSnapshot.axes[change.index]
      : idleSnapshot.buttons[change.index];
    mapping[pressedKey] = change.type === 'axis'
      ? currentSnapshot.axes[change.index]
      : currentSnapshot.buttons[change.index];
  }

  function captureCalibrationStep() {
    if (inputProfileSaveBusy) return;
    if (!calibrationState) {
      startCalibrationWizard();
      return;
    }
    if (calibrationState.stepIndex >= CALIBRATION_STEPS.length) {
      saveCalibrationMapping();
      return;
    }
    const gamepad = getCalibrationGamepad();
    if (!gamepad || gamepad.index !== calibrationState.gamepadIndex) {
      calibrationError.textContent = '開始時と同じハンコンを接続してください。';
      return;
    }
    const step = CALIBRATION_STEPS[calibrationState.stepIndex];
    const current = snapshotCalibrationInput(gamepad);
    const mapping = calibrationState.mapping;
    let change = null;

    if (step.button) {
      calibrationError.textContent = 'この工程では入力機器のボタンを押すか、Skipを選択してください。';
      return;
    }

    switch (step.id) {
      case 'steeringCenter':
        calibrationState.steeringCenterSnapshot = current;
        break;
      case 'steeringLeft':
        change = findCalibrationChange(calibrationState.steeringCenterSnapshot, current, {
          allowButtons: false,
        });
        if (!change) {
          calibrationError.textContent = `操舵軸を検出できません。左端まで動かしてください。${describeCalibrationAxisDelta(calibrationState.steeringCenterSnapshot, current)}`;
          return;
        }
        mapping.steeringAxis = change.index;
        mapping.steeringCenter = calibrationState.steeringCenterSnapshot.axes[change.index];
        mapping.steeringLeft = current.axes[change.index];
        mapping.steeringInvert = mapping.steeringLeft > mapping.steeringCenter;
        calibrationLive.textContent = `STEERING A${change.index} center=${mapping.steeringCenter.toFixed(3)} left=${mapping.steeringLeft.toFixed(3)} delta=${change.delta.toFixed(3)}`;
        break;
      case 'steeringRight':
        if (mapping.steeringAxis === null
          || Math.abs(current.axes[mapping.steeringAxis] - mapping.steeringLeft) < 0.3) {
          calibrationError.textContent = `左端との差が不足しています。右端まで回してください。${describeCalibrationAxisDelta(calibrationState.steeringCenterSnapshot, current)}`;
          return;
        }
        mapping.steeringRight = current.axes[mapping.steeringAxis];
        calibrationLive.textContent = `STEERING A${mapping.steeringAxis} center=${mapping.steeringCenter.toFixed(3)} right=${mapping.steeringRight.toFixed(3)} span=${Math.abs(mapping.steeringRight - mapping.steeringLeft).toFixed(3)}`;
        break;
      case 'throttleIdle':
        calibrationState.throttleIdleSnapshot = current;
        break;
      case 'throttlePressed':
        change = findCalibrationChange(
          calibrationState.throttleIdleSnapshot,
          current,
          { excludedAxes: [mapping.steeringAxis] },
        );
        if (!change) {
          calibrationError.textContent = 'アクセル入力の変化を検出できません。奥まで踏み込んでください。';
          return;
        }
        setCalibrationPedal(mapping, 'throttle', change, calibrationState.throttleIdleSnapshot, current);
        break;
      case 'brakeIdle':
        calibrationState.brakeIdleSnapshot = current;
        break;
      case 'brakePressed': {
        const excludedButtons = mapping.throttleButton >= 0 ? [mapping.throttleButton] : [];
        change = findCalibrationChange(calibrationState.brakeIdleSnapshot, current, {
          excludedAxes: [mapping.steeringAxis],
          excludedButtons,
        });
        if (!change) {
          calibrationError.textContent = 'ブレーキ入力の変化を検出できません。奥まで踏み込んでください。';
          return;
        }
        if (change.type === 'axis' && change.index === mapping.throttleAxis) {
          const opposite = window.FpvGamepadProfiles?.haveOppositeCalibrationDirections?.(
            mapping.throttleIdle,
            mapping.throttlePressed,
            calibrationState.brakeIdleSnapshot.axes[change.index],
            current.axes[change.index],
          );
          if (!opposite) {
            calibrationError.textContent = '同じ軸を使う場合、ブレーキはアクセルと反対方向へ入力してください。';
            return;
          }
        }
        setCalibrationPedal(mapping, 'brake', change, calibrationState.brakeIdleSnapshot, current);
        break;
      }
      default:
        return;
    }
    if (!calibrationLive.textContent.startsWith('STEERING ')) {
      calibrationLive.textContent = describeCalibrationInput(current);
    }
    advanceCalibration(gamepad);
  }

  function getCalibrationButtonMappingKey(stepId) {
    return {
      paddleLeft: 'paddleLeftButton',
      paddleRight: 'paddleRightButton',
      driveButton: 'driveButton',
      ffbPresetButton: 'ffbPresetButton',
      menuButton: 'menuButton',
    }[stepId] || '';
  }

  function captureCalibrationButton(gamepad, buttonIndex) {
    if (!calibrationState) {
      return;
    }
    const step = CALIBRATION_STEPS[calibrationState.stepIndex];
    if (!step?.button) {
      return;
    }
    const mappingKey = getCalibrationButtonMappingKey(step.id);
    const assigned = [
      mappingKey !== 'paddleLeftButton' && calibrationState.mapping.paddleLeftButton,
      mappingKey !== 'paddleRightButton' && calibrationState.mapping.paddleRightButton,
      mappingKey !== 'driveButton' && calibrationState.mapping.driveButton,
      mappingKey !== 'ffbPresetButton' && calibrationState.mapping.ffbPresetButton,
      mappingKey !== 'menuButton' && calibrationState.mapping.menuButton,
    ].filter((value) => Number.isInteger(value) && value >= 0);
    if (assigned.includes(buttonIndex)) {
      calibrationError.textContent = `Button ${buttonIndex} は別の操作に割り当て済みです。`;
      return;
    }
    calibrationState.mapping[mappingKey] = buttonIndex;
    calibrationLive.textContent = `BUTTON ${buttonIndex} / ${gamepad.id || 'Unknown gamepad'}`;
    advanceCalibration(gamepad);
  }

  function skipCalibrationStep() {
    if (inputProfileSaveBusy) return;
    if (!calibrationState) return;
    const step = CALIBRATION_STEPS[calibrationState.stepIndex];
    if (!step?.optional) {
      calibrationError.textContent = 'この工程は走行に必要なためスキップできません。';
      return;
    }
    const mappingKey = getCalibrationButtonMappingKey(step.id);
    if (mappingKey) calibrationState.mapping[mappingKey] = -1;
    calibrationLive.textContent = `${step.title} / NOT ASSIGNED`;
    advanceCalibration(getCalibrationGamepad());
  }

  function pollCalibrationGamepad(gamepad) {
    if (!calibrationState || gamepad.index !== calibrationState.gamepadIndex) {
      return;
    }
    const snapshot = snapshotCalibrationInput(gamepad);
    calibrationLive.textContent = describeCalibrationInput(snapshot);
    const step = CALIBRATION_STEPS[calibrationState.stepIndex];
    for (let index = 0; index < gamepad.buttons.length; index += 1) {
      const pressed = getGamepadButtonValue(gamepad, index) >= 0.5;
      const previous = calibrationButtonState.get(index) === true;
      calibrationButtonState.set(index, pressed);
      if (pressed && !previous && step?.button) {
        captureCalibrationButton(gamepad, index);
        break;
      }
    }
  }

  function validateCalibrationMapping(mapping) {
    if (!Number.isInteger(mapping?.steeringAxis) || mapping.steeringAxis < 0) {
      return '操舵軸が記録されていません。';
    }
    if (![mapping.steeringCenter, mapping.steeringLeft, mapping.steeringRight].every(Number.isFinite)
      || Math.abs(mapping.steeringLeft - mapping.steeringCenter) < 0.15
      || Math.abs(mapping.steeringRight - mapping.steeringCenter) < 0.15
      || Math.abs(mapping.steeringRight - mapping.steeringLeft) < 0.3) {
      return '操舵の中央・左右端の範囲が不足しています。';
    }
    const hasThrottle = (Number.isInteger(mapping.throttleAxis) && mapping.throttleAxis >= 0)
      || (Number.isInteger(mapping.throttleButton) && mapping.throttleButton >= 0);
    const hasBrake = (Number.isInteger(mapping.brakeAxis) && mapping.brakeAxis >= 0)
      || (Number.isInteger(mapping.brakeButton) && mapping.brakeButton >= 0);
    if (!hasThrottle || Math.abs(mapping.throttlePressed - mapping.throttleIdle) < 0.15) {
      return 'アクセル入力が記録されていません。';
    }
    if (!hasBrake || Math.abs(mapping.brakePressed - mapping.brakeIdle) < 0.15) {
      return 'ブレーキ入力が記録されていません。';
    }
    if (mapping.throttleAxis >= 0 && mapping.throttleAxis === mapping.brakeAxis) {
      const opposite = window.FpvGamepadProfiles?.haveOppositeCalibrationDirections?.(
        mapping.throttleIdle,
        mapping.throttlePressed,
        mapping.brakeIdle,
        mapping.brakePressed,
      );
      if (!opposite) {
        return '同一軸のアクセルとブレーキは反対方向へ記録してください。';
      }
    }
    return '';
  }

  async function saveCalibrationMapping() {
    if (inputProfileSaveBusy) return;
    if (!calibrationState?.mapping) {
      return;
    }
    const mapping = { ...calibrationState.mapping };
    const validationError = validateCalibrationMapping(mapping);
    if (validationError) {
      calibrationError.textContent = validationError;
      return;
    }
    inputProfileSaveBusy = true;
    calibrationError.textContent = '設定を保存中…';
    try {
      if (pcInputClient.state === 'loading' || pcInputClient.state === 'error')
        throw new Error(pcInputClient.detail || 'PC共通設定の確認完了を待ってください。');
      if (pcInputClient.state === 'ready') {
        const pad = getCalibrationGamepad();
        const saved = await pcInputClient.save(mapping, pad);
        mapping.inputProfileKey = saved.key;
      }
      window.localStorage?.setItem(GAMEPAD_PROFILE_STORAGE_KEY, JSON.stringify(mapping));
      const profileApi = window.FpvGamepadProfiles;
      if (profileApi?.load && profileApi?.saveProfile && mapping.profileKey) {
        const device = getRelayDevice();
        const scope = device ? `device:${device}` : '';
        const store = profileApi.load(window.localStorage, scope);
        profileApi.saveProfile(window.localStorage, store, mapping.profileKey, mapping, scope);
      }
      recordEvent('gamepad calibration saved', mapping.profileKey || mapping.id);
      setDriveEnabled(false);
      window.location.reload();
    } catch (error) {
      calibrationError.textContent = `保存に失敗しました: ${error.message || error}`;
    } finally { inputProfileSaveBusy = false; }
  }

  function openInputSetup() {
    setDriveEnabled(false);
    if (roomLockActive() && (!roomLease || roomLease.authenticated !== true)) {
      recordEvent('input setup blocked', 'room lease is not authenticated');
      updateUiState();
      return;
    }
    // Relay 配布版は pilot.html と gamepad.html が同じ階層、GitHub Pages 正本は
    // variants/relay/pilot.html からリポジトリ直下の gamepad.html を参照する。
    const inputSetupPath = /\/variants\/relay\/pilot\.html$/i.test(location.pathname)
      ? '../../gamepad.html'
      : 'gamepad.html';
    const url = new URL(inputSetupPath, location.href);
    const device = getRelayDevice();
    if (device) {
      url.searchParams.set('device', device);
    }
    url.searchParams.set('viewer', 'relay-pilot');
    url.searchParams.set('relayPilotPath', 'flat');
    url.searchParams.set('ffbUrl', FFB_BRIDGE_URL);
    const returnUrl = new URL(location.href);
    returnUrl.searchParams.delete('pilotTicket');
    returnUrl.searchParams.delete('sessionTicket');
    if (returnUrl.hash.length > 1) {
      const hashParams = new URLSearchParams(returnUrl.hash.slice(1));
      hashParams.delete('pilotTicket');
      hashParams.delete('sessionTicket');
      const nextHash = hashParams.toString();
      returnUrl.hash = nextHash ? `#${nextHash}` : '';
    }
    url.searchParams.set('returnUrl', returnUrl.toString());
    window.location.assign(url.toString());
  }

  function setElementHidden(element, hidden) {
    if (!element) {
      return;
    }
    element.hidden = hidden;
    element.style.display = hidden ? 'none' : '';
  }

  function applyMediaControlsVisibility() {
    const hidden = !MEDIA_CONTROLS_VISIBLE;
    setElementHidden(btnAudio, hidden);
    setElementHidden(btnAudioFilter, hidden);
    setElementHidden(btnM5Audio, hidden);
    setElementHidden(micControl, hidden);
    setElementHidden(m5AudioState?.closest('.debug-only'), hidden);
  }

  endpointInput.value = getInitialHost();
  syncCommandFromSliders();
  updateFfbPresetControls();
  initializeFfb();

  steeringInput.addEventListener('input', syncCommandFromSliders);
  throttleInput.addEventListener('input', syncCommandFromSliders);
  if (rcJoystick) {
    rcJoystick.addEventListener('pointerdown', onVirtualJoystickPointerDown);
    rcJoystick.addEventListener('pointermove', onVirtualJoystickPointerMove);
    rcJoystick.addEventListener('pointerup', onVirtualJoystickPointerEnd);
    rcJoystick.addEventListener('pointercancel', onVirtualJoystickPointerEnd);
    rcJoystick.addEventListener('lostpointercapture', onVirtualJoystickPointerEnd);
    window.addEventListener('pointerup', onVirtualJoystickPointerEnd);
    window.addEventListener('pointercancel', onVirtualJoystickPointerEnd);
  }
  btnDrive.addEventListener('click', () => toggleDrive());
  inputSetSetup = window.MomoInputSetSetup.create({ runtime: inputSetRuntime,
    onOpen: () => { setDriveEnabled(false); setMenuOpen(false); }, legacyMapping: () => GAMEPAD_PROFILE });
  document.getElementById('btnInputSetCalibration')?.addEventListener('click', () => inputSetSetup.open());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && inputSetRuntime.active) { setDriveEnabled(false); inputSetRuntime.resetEdges(); }
  });
  for (const event of ['gamepadconnected', 'gamepaddisconnected']) window.addEventListener(event, e => {
    if (inputSetRuntime.active && inputSetRuntime.usesDevice(e.gamepad)) {
      setDriveEnabled(false); inputSetRuntime.resetEdges();
    }
  });
  if (driveHudMode) {
    driveHudMode.addEventListener('click', () => toggleDrive());
  }
  if (driveHudConnection) {
    driveHudConnection.addEventListener('click', disconnect);
  }
  for (const button of gearButtons) {
    button.addEventListener('click', () => setThrottleGear(button.dataset.gear));
  }
  if (btnSend) {
    btnSend.addEventListener('click', () => sendCommand(lastRcCommand));
  }
  if (dataTextInput) {
    dataTextInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        sendCommand(lastRcCommand);
      }
    });
  }
  if (btnNeutral) {
    btnNeutral.addEventListener('click', () => {
      setNeutralCommand();
      sendCommand(lastRcCommand);
    });
  }
  if (btnDisconnect) {
    btnDisconnect.addEventListener('click', disconnect);
  }
  btnReconnect.addEventListener('click', () => {
    if (isConnectionActive()) {
      disconnect();
      return;
    }
    connect().catch((error) => {
      recordEvent('connect failed', error.message || String(error));
      updateUiState();
    });
  });
  btnFullscreen.addEventListener('click', () => {
    document.documentElement.requestFullscreen?.();
  });
  btnMenu?.addEventListener('click', toggleMenu);
  btnMenuClose?.addEventListener('click', () => setMenuOpen(false));
  btnCarSelect?.addEventListener('click', openGarage);
  btnStartCalibration?.addEventListener('click', startCalibrationWizard);
  document.getElementById('btnSavePcInput')?.addEventListener('click', saveCurrentPcInput);
  btnCalibrationCapture?.addEventListener('click', captureCalibrationStep);
  btnCalibrationSkip?.addEventListener('click', skipCalibrationStep);
  btnCalibrationBack?.addEventListener('click', backCalibrationStep);
  btnCalibrationRestart?.addEventListener('click', startCalibrationWizard);
  btnCalibrationCancel?.addEventListener('click', closeCalibrationWizard);
  menuOverlay?.addEventListener('click', (event) => {
    if (event.target === menuOverlay) {
      setMenuOpen(false);
    }
  });
  btnFlip.addEventListener('click', toggleVideoFlip);
  btnMirror.addEventListener('click', toggleVideoMirror);
  btnAudio.addEventListener('click', toggleAudio);
  btnAudioFilter?.addEventListener('click', toggleAudioFilter);
  raceAnnounceLanguageSelect?.addEventListener('change', () => {
    setRaceAnnouncementLanguage(raceAnnounceLanguageSelect.value);
  });
  btnM5Audio?.addEventListener('click', async () => {
    if (!m5AudioPlayer) {
      return;
    }
    const accepted = await applyM5AudioPreference(!m5AudioPreferredEnabled, true);
    if (!accepted) {
      recordEvent('m5 audio unavailable');
    }
  });
  btnM5AudioStart?.addEventListener('click', retryPreferredM5Audio);
  for (const eventType of ['pointerdown', 'touchend', 'keydown', 'click']) {
    document.addEventListener(eventType, retryPreferredM5Audio, { capture: true });
  }
  for (const button of drivingModeButtons) {
    button.addEventListener('click', () => requestDrivingMode(button.dataset.drivingMode));
  }
  btnMic?.addEventListener('click', toggleMic);
  micVolumeInput?.addEventListener('input', () => setMicVolume());
  btnDebug.addEventListener('click', toggleDebugOsd);
  btnInputSetup.addEventListener('click', openInputSetup);
  for (const button of ffbPresetButtons) {
    button.addEventListener('click', () => setFfbPreset(button.dataset.ffbPreset));
  }
  window.addEventListener('keydown', onControlKeyDown);
  window.addEventListener('keyup', onControlKeyUp);
  remoteVideo.addEventListener('loadedmetadata', updateUiState);
  remoteVideo.addEventListener('resize', updateUiState);
  if (micVolumeInput) {
    micVolumeInput.value = String(MIC_DEFAULT_VOLUME);
  }
  setMicVolume(MIC_DEFAULT_VOLUME);
  updateMicUi();

  window.fpvViewer = {
    connect,
    disconnect,
    scheduleReconnect,
    sendCommand,
    setDriveEnabled,
    setDebugOsd,
    setVideoFlip,
    setVideoMirror,
    setMicEnabled,
    getCaptureSnapshot: () => ({
      build_id: PILOT_BUILD_ID,
      variant: 'relay-pilot',
      operation_tutorial: operationTutorial?.snapshot() || null,
      standby_return: standbyReturn?.snapshot() || null,
      drive_enabled: rcDriveEnabled,
      drive_requested: driveRequested,
      imu_drive: currentDriveCalibration(),
      last_command: lastRcCommand,
      command_line: `${lastRcCommand}\n`,
      data_channel_state: dataChannel?.readyState || 'closed',
      transport_generation: transportGeneration,
      command_channel: snapshotDataChannelForCapture(dataChannel),
      telemetry_channel: snapshotDataChannelForCapture(telemetryChannel),
      drive_channel: snapshotDataChannelForCapture(driveChannel),
      race_channel: snapshotDataChannelForCapture(raceChannel),
      events_channel: snapshotDataChannelForCapture(eventsChannel),
      downlink_transport: usesWebSocketDownlink() ? 'websocket' : 'datachannel',
      endpoint: endpointInput.value,
      source_identity: {
        signaling_mode: SIGNALING_MODE,
        relay_device: getRelayDevice() || null,
        room_id: AYAME_ROOM_ID || null,
        race_car_id: RACE_CAR_ID || null,
      },
    }),
    getDiagnostics: () => ({
      inputSet: inputSetRuntime.snapshot(),
      reconnectCount,
      lastReconnectAt,
      lastReconnectReason,
      lastWsClose,
      webRtcStats: lastWebRtcStatsSnapshot,
      eventCounters: { ...eventCounters },
      eventLog: eventLog.slice(),
      videoFreezeTimeoutMs: VIDEO_FREEZE_TIMEOUT_MS,
      autoReconnectOnVideoLost: AUTO_RECONNECT_ON_VIDEO_LOST,
      autoReconnect: AUTO_RECONNECT,
      audioFilter: {
        enabled: audioFilterEnabled,
        frequencies: AUDIO_FILTER_FREQS.slice(),
        q: AUDIO_FILTER_Q,
        contextState: audioContext?.state || 'none',
      },
		m5Audio: m5AudioPlayer?.snapshot() || null,
		raceAudio: {
			enabled: remoteRaceAudioEnabled,
			channel: snapshotDataChannelForCapture(raceAudioChannel),
			paused: remoteRaceAudio.paused,
			playbackBlocked: remoteRaceAudioPlaybackBlocked || null,
			track: (() => {
				const track = getRemoteRaceAudioTrack();
				return track ? {
					readyState: track.readyState,
					muted: track.muted,
					enabled: track.enabled,
				} : null;
			})(),
		},
      downlink: {
        transport: usesWebSocketDownlink() ? 'websocket' : 'datachannel',
        websocketState: ws ? ['connecting', 'open', 'closing', 'closed'][ws.readyState] : 'none',
        telemetryChannel: snapshotDataChannelForCapture(telemetryChannel),
        raceChannel: snapshotDataChannelForCapture(raceChannel),
        eventsChannel: snapshotDataChannelForCapture(eventsChannel),
      },
      notifications: notificationController.getState(),
      motion: getMotionSnapshot(),
      gamepad: {
        enabled: GAMEPAD_ENABLED,
        index: gamepadInput.index,
        steeringAxis: gamepadInput.steeringAxis,
        steeringInvert: gamepadInput.steeringInvert,
        steeringGain: gamepadInput.steeringGain,
        steeringDeadzone: gamepadInput.steeringDeadzone,
        throttleAxis: gamepadInput.throttleAxis,
        throttleButton: gamepadInput.throttleButton,
        throttleInvert: gamepadInput.throttleInvert,
        brakeAxis: gamepadInput.brakeAxis,
        brakeButton: gamepadInput.brakeButton,
        brakeInvert: gamepadInput.brakeInvert,
        pedalDeadzone: gamepadInput.pedalDeadzone,
        driveButton: gamepadInput.driveButton,
        paddleLeftButton: gamepadInput.paddleLeftButton,
        paddleRightButton: gamepadInput.paddleRightButton,
        ffbPresetButton: gamepadInput.ffbPresetButton,
        menuButton: gamepadInput.menuButton,
        profileId: GAMEPAD_PROFILE.id || '',
        pcProfileState: pcInputClient.state,
        pcProfileError: pcInputClient.detail || inputProfileBlockedReason || null,
      },
      ffb: {
        enabled: FFB_ENABLED,
        activePreset: activeFfbPreset,
        bridge: ffbClient?.snapshot?.() || null,
      },
    }),
    getPeerConnection: () => peerConnection,
  };

  setVideoFlip(isFlipEnabledByDefault());
  setVideoMirror(isMirrorEnabledByDefault());
  setAudioEnabled(false);
  setAudioFilterEnabled(AUDIO_FILTER_DEFAULT);
  setRaceAnnouncementLanguage(raceAnnounceLanguage, false);
  m5AudioPlayer = window.MomoM5Audio?.createPlayer({ onState: updateM5AudioUi }) || null;
  window.MomoM5Audio?.bindGainControl(m5AudioPlayer, document.getElementById('m5AudioGain'));
  updateM5AudioUi();
  void applyM5AudioPreference().then((accepted) => {
    if (!accepted) {
      recordEvent('m5 audio unavailable');
    } else if (m5AudioPlayer?.snapshot().waitingForInteraction) {
      recordEvent('m5 audio waiting for user interaction');
    }
  });
  applyMediaControlsVisibility();
  setElementHidden(btnCarSelect, !GARAGE_AVAILABLE || LOCAL_DUMMY_PLUG);
  window.momoRaceHud = {
    setState: setRaceState,
    reset: () => setRaceState({ reset: true }),
    getState: () => ({
      ...raceState,
      laps: raceState.laps.slice(),
      rivals: raceState.rivals.map((rival) => ({ ...rival })),
    }),
    testBattle: () => setRaceState(createRaceBattleDemoState()),
    testAnnouncement: () => speakRaceLapAnnouncement(raceAnnouncer.buildLapAnnouncement({
      lap: 1,
      lapTimeMs: 18_320,
      bestLapMs: 18_320,
      position: 1,
      language: raceAnnounceLanguage,
    })),
    testSignalSound: (signal = 'red') => {
      unlockRaceSignalSound();
      return signal === 'green' ? playRaceGreenSignalSound() : playRaceCountdownSignalSound();
    },
    getSignalSoundDiagnostics: () => ({
      enabled: RACE_SIGNAL_SOUND_ENABLED,
      volume: RACE_SIGNAL_SOUND_VOLUME,
      unlocked: raceSignalSoundUnlocked,
      audioContextState: raceSignalAudioContext?.state || 'none',
      lastKey: lastRaceSignalSoundKey || null,
    }),
    getAnnouncementDiagnostics: () => ({
      enabled: isRaceAnnouncementEnabled(),
      supported: supportsRaceAnnouncement(),
      language: raceAnnounceLanguage,
      voice: selectedRaceAnnouncementVoiceName || RACE_ANNOUNCE_VOICE || null,
		mode: getRaceAudioMode(),
		browserKokoroState,
		browserKokoroWarmupState,
		browserKokoroFailure: browserKokoroFailure || null,
		browserKokoro: browserKokoroClient?.snapshot?.() || null,
      rate: RACE_ANNOUNCE_RATE,
      volume: RACE_ANNOUNCE_VOLUME,
      lastKey: lastRaceLapAnnouncementKey || null,
    }),
    getMilestoneDiagnostics: () => ({
      key: lastRaceMilestoneKey || null,
      visible: Boolean(raceMilestone && !raceMilestone.hidden),
      kind: raceMilestone?.dataset.kind || null,
      result: raceMilestone?.dataset.result || null,
      summaryDelayMs: RACE_SUMMARY_DELAY_MS,
      summaryScheduled: Boolean(scheduledRaceSummaryKey),
    }),
    getNotificationDiagnostics: () => notificationController.getState(),
    getMapDiagnostics: () => ({
      enabled: RACE_MAP_ENABLED,
      metricsEnabled: RACE_MAP_METRICS_ENABLED,
      fixtureCars: RACE_MAP_FIXTURE_CARS,
      stateCars: raceState.rivals.length,
      markerNodes: raceCourseMarkerNodes.size,
      pathSamples: raceCourseLookup?.samples || 0,
      render: raceMapRenderSampler.snapshot(),
      longTasks: raceMapLongTaskTracker.snapshot(),
    }),
    resetMapDiagnostics: () => {
      raceMapRenderSampler.reset();
      raceMapLongTaskTracker.reset();
    },
    setMapFixture: (count) => setRaceState(raceUiPerformance.createRaceFixture(count)),
  };
  window.addEventListener('momo-race-state', (event) => setRaceState(event.detail));
	window.addEventListener('pointerdown', unlockRaceSignalSound);
	window.addEventListener('keydown', unlockRaceSignalSound);
	window.addEventListener('pointerdown', unlockRemoteRaceAudioPlayback);
	window.addEventListener('keydown', unlockRemoteRaceAudioPlayback);
  window.addEventListener('pointerdown', prepareRaceAnnouncement);
  window.addEventListener('keydown', prepareRaceAnnouncement);
  window.speechSynthesis?.addEventListener?.('voiceschanged', prepareRaceAnnouncement);
  renderRaceHud();
  if (RACE_MAP_METRICS_ENABLED) raceMapLongTaskTracker.start();
  startRaceBattleDemo();
  startRaceMilestoneDemo();
  startRaceCourseMapAnimation();
  window.setInterval(() => {
    renderPitStopwatch();
    updateDrivingModeUi();
    if (
      raceState.clockRunning
      || raceState.phaseCode === 'countdown'
      || raceState.phaseCode === 'green'
    ) {
      renderRaceClock();
      syncRaceStartSignalSound();
    }
  }, 100);
  if (usesRelayTransport()) {
    document.body.classList.add('relay-mode');
    const device = getRelayDevice();
    if (device) {
      document.title = `${document.title} - ${device}`;
    }
    for (const control of [btnAudio, btnAudioFilter, btnMic, micVolumeInput]) {
      if (control) {
        control.disabled = true;
      }
    }
    recordEvent('relay mode', 'video + telemetry + RC command');
  }
  setDebugOsd(isDebugEnabledByDefault());
  initializeCursorAutoHide();
  updateOsdScale();
  window.addEventListener('resize', updateOsdScale);
  window.visualViewport?.addEventListener('resize', updateOsdScale);
  vehicleResourceResizeObserver = new ResizeObserver(scheduleVehicleResourceLayout);
  for (const node of [driveHud, vehicleResourceHud]) {
    if (node) vehicleResourceResizeObserver.observe(node);
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      visibleSince = performance.now();
    }
  });
  window.addEventListener('pagehide', () => {
    localizationMap?.stop();
    vehicleResourceResizeObserver?.disconnect();
    if (vehicleResourceLayoutFrame !== null) window.cancelAnimationFrame(vehicleResourceLayoutFrame);
    if (driveHudRenderFrame !== null) window.cancelAnimationFrame(driveHudRenderFrame);
    vehicleResourceLayoutFrame = null;
    driveHudRenderFrame = null;
    stopRaceAnnouncement();
		browserKokoroClient?.shutdown();
    raceMapLongTaskTracker.stop();
    shutdownForPageHide();
  });
  startFpsMonitor();
  startLinkMonitor();
  startStatsMonitor();
  startOsdMonitor();
  startDcPingMonitor();
  updateHostUi(getEndpointHostName());
  startRoomLockStatusMonitor();
  startGamepadPoller();
  if (GAMEPAD_ENABLED) pcInputClient.load().then(() => { inputProfileCheckGeneration = -1; syncPcInputProfile(); });
  else setPcInputStatus('ハンコン入力は無効です。');
  updateGearUi();
  updateControlUiMode();
  if (DRIVE_UI_TEST_HEALTH >= 0 && DRIVE_UI_TEST_HEALTH <= 100) {
    const hp = Math.round(DRIVE_UI_TEST_HEALTH * 10) / 10;
		const fuel = Math.max(0, Math.min(100, DRIVE_UI_TEST_FUEL));
		const boost = Math.max(0, Math.min(100, DRIVE_UI_TEST_BOOST));
		const boostState = ['charging', 'ready', 'active'].includes(DRIVE_UI_TEST_BOOST_STATE)
			? DRIVE_UI_TEST_BOOST_STATE : 'charging';
		const testBoostEnabled = getBooleanParam('boostEnabledUiTest', true);
		applyVehicleGameplay(`VGS:1,${JSON.stringify({
			damageEnabled: getBooleanParam('damageEnabledUiTest', true),
			fuelConsumptionEnabled: getBooleanParam('fuelEnabledUiTest', true),
			hp,
			speedCap: 1,
			mode: vehicleHealthModeForUiTest(hp),
			fuel,
			fuelState: fuel <= 0 ? 'empty' : fuel <= 20 ? 'low' : 'normal',
			boost: testBoostEnabled ? boost : 0,
			boostState: testBoostEnabled ? boostState : 'charging',
			boostRemainingMs: testBoostEnabled && boostState === 'active' ? 1800 : 0,
			gear: testBoostEnabled && boostState === 'active' ? 4 : 3,
			normalGearMax: testBoostEnabled ? 3 : 5,
			drivingMode: testBoostEnabled ? 'normal' : 'expert',
			boostEnabled: testBoostEnabled,
		})}`);
		if (DRIVE_UI_TEST_PIT) {
			const serverTimeMs = Date.now();
			applyPitPresence(`PIT:1,${JSON.stringify({
				carId: RACE_CAR_ID || raceState.carId || 'CP-1',
				present: true,
				entryId: 'ui-test-pit-entry',
				enteredAtUnixMs: serverTimeMs - 3200,
				serverTimeMs,
				serviceState: hp >= 100 && fuel >= 100 ? 'complete' : 'servicing',
				lastAcceptedTick: 0,
			})}`);
		}
  }
  if (AUTO_START) {
    connect().catch((error) => {
      recordEvent('connect failed', error.message || String(error));
      updateUiState();
    });
  } else {
    shouldReconnect = false;
    recordEvent('manual connect required');
    updateUiState();
  }
})();
