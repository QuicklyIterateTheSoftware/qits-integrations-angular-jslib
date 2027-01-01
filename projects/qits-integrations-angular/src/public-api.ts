export { initQitsIntegration } from './lib/init-qits-integration';
export type { QitsIntegrationOptions } from './lib/init-qits-integration';
export { matchedRoutePath } from './lib/route-telemetry';
export { provideQitsIntegration } from './lib/provide-qits-integration';
export type { QitsIntegrationFeature } from './lib/provide-qits-integration';
export { withFeatureCapture } from './lib/with-feature-capture';
export type { CaptureFeatureOptions } from './lib/capture-config';
export { captureNow } from './lib/capture-now';
export type { CaptureNowOptions, CaptureResult } from './lib/capture-now';
export type { CaptureFetch } from './lib/capture-transport';
export { DATA_QITS_CAPTURE_REDACT, freezeDocument, freezeElement } from './lib/document-freeze';
export type { FreezeOptions, FrozenDocument } from './lib/document-freeze';
export { pickElement } from './lib/element-picker';
export type { PickElementOptions } from './lib/element-picker';
export { captureElementScreenshot } from './lib/screenshot-capture';
export { QITS_ELEMENT_SHARE } from './lib/element-share';
export type {
  QitsElementScreenshot,
  QitsElementShareHandler,
  QitsElementShareRequest,
  QitsElementShareResult,
  QitsElementShareTarget,
} from './lib/element-share';
export { nearestAppComponent } from './lib/app-component';
export type { CaptureScreenshot, CaptureSelection } from './lib/capture-payload';
export { withQitsSnapshot } from './lib/with-qits-snapshot';
export { registerCaptureState } from './lib/capture-state';
export type { CaptureStateSupplier } from './lib/capture-state';
export { consume, NOTHING } from './lib/consume';
export type { Consumed, ConsumedPaths } from './lib/consume';
export { qitsOperation } from './lib/resources/operation';
export type {
  QitsAnswer,
  QitsHttpMethod,
  QitsOperation,
  QitsOperationError,
  QitsOperationIdentity,
  QitsOperationKind,
  QitsOperationSpec,
  QitsOperationValue,
} from './lib/resources/operation';
export { QitsApiError } from './lib/resources/api-error';
export {
  QITS_DOMAIN_EVENTS,
  REFRESH_DEBOUNCE_MS,
  REFRESH_LONGEST_WAIT_MS,
} from './lib/resources/domain-events';
export type {
  QitsDomainEvent,
  QitsDomainEvents,
  QitsRefreshOn,
} from './lib/resources/domain-events';
export { qitsResource } from './lib/resources/qits-resource';
export type { QitsResourceOptions, QitsResourceRef } from './lib/resources/qits-resource';
export { QitsStaleReads } from './lib/resources/stale-reads';
export type { QitsStaleRead } from './lib/resources/stale-reads';
export { qitsMutation } from './lib/resources/qits-mutation';
export type {
  QitsMutation,
  QitsMutationOptions,
  QitsReloadable,
} from './lib/resources/qits-mutation';
export type { QitsMutationStatus, QitsResourceStatus } from './lib/resources/status';
export {
  provideQitsOffline,
  QitsOffline,
  qitsOfflineReloadGuard,
} from './lib/offline/qits-offline';
export { QitsOfflineError } from './lib/offline/offline-types';
export {
  ɵdeleteQitsOfflineStores,
  ɵpinQitsOfflineCacheClock,
  ɵQITS_OFFLINE_STORE_PREFIX,
  ɵqitsOfflineState,
} from './lib/offline/offline-testing';
export type {
  ɵQitsOfflineCachedRead,
  ɵQitsOfflineOutboxEntry,
  ɵQitsOfflineState,
} from './lib/offline/offline-testing';
export type {
  QitsConflict,
  QitsMutationOfflinePolicy,
  QitsOfflineFailure,
  QitsOfflineOperation,
  QitsOfflineOptions,
  QitsOutboxEntry,
  QitsOutboxParams,
  QitsOutboxState,
  QitsRecordChange,
  QitsRecordId,
  QitsResourceOfflinePolicy,
  QitsSignOutOptions,
  QitsSignOutResult,
} from './lib/offline/offline-types';
export { provideQitsBearerSignIn } from './lib/sign-in/provide-qits-bearer-sign-in';
export {
  CALLBACK_PATH,
  isPlatformSocketUrl,
  isPlatformUrl,
  platformDomainOf,
  QITS_SIGN_IN,
  resolveTrustedWorkspacesOrigin,
} from './lib/sign-in/sign-in-settings';
export type { QitsBearerSignInOptions, QitsSignInSettings } from './lib/sign-in/sign-in-settings';
export {
  EXPIRY_SKEW_MS,
  QITS_SIGN_IN_FETCH,
  QitsSignInError,
  QitsTokens,
  REFRESH_AHEAD_MS,
  TOKEN_REQUEST_TIMEOUT_MS,
} from './lib/sign-in/qits-tokens';
export type { QitsSignInFailure, QitsTokenFailure } from './lib/sign-in/qits-tokens';
export { QitsSession, qitsSignedInGuard } from './lib/sign-in/qits-session';
export { qitsBearerInterceptor } from './lib/sign-in/bearer-interceptor';
export { QitsBearerFetch } from './lib/sign-in/bearer-fetch';
export { QitsAuthCallbackPage, qitsAuthCallbackRoute } from './lib/sign-in/auth-callback.page';
export {
  BEARER_PROTOCOL,
  BearerWebSocket,
  QITS_WEB_SOCKET,
  WEB_SOCKET_CLOSED,
  WEB_SOCKET_CONNECTING,
  WEB_SOCKET_OPEN,
} from './lib/sign-in/bearer-web-socket';
export type { WebSocketFactory, WebSocketLike } from './lib/sign-in/bearer-web-socket';
export {
  FetchEventSource,
  QITS_EVENT_SOURCE,
  RECONNECT_MS,
  SseParser,
} from './lib/sign-in/fetch-event-source';
export type {
  EventSourceFactory,
  EventSourceLike,
  FetchEventSourceOptions,
  SseMessage,
} from './lib/sign-in/fetch-event-source';
export { base64Url, randomToken, s256Challenge } from './lib/sign-in/pkce';
export { exit, external, outcomes, QITS_LEAVE_APP, returnTo, stay } from './lib/outcomes/outcomes';
export type {
  ExitGoOptions,
  ExitOutcome,
  ExitSpec,
  ExternalOutcome,
  ExternalSpec,
  GoArgs,
  InteractionName,
  Outcome,
  Outcomes,
  OutcomeSpec,
  OutcomesOptions,
  PathParams,
  QitsApp,
  ReturnToOutcome,
  ReturnToSpec,
  RoutePath,
  StayOutcome,
  StaySpec,
  UrlArgs,
} from './lib/outcomes/outcomes';
export { outcomeMark } from './lib/outcomes/outcome-mark';
export { QITS_ENTRY } from './lib/outcomes/entry';
export { QitsExit } from './lib/outcomes/qits-exit.directive';
export type { ExitCurrent } from './lib/outcomes/qits-exit.directive';
export { QitsTriggers } from './lib/outcomes/qits-triggers.directive';
export { ɵsetOutcomeRecorder } from './lib/outcomes/outcome-recorder';
export type { OutcomeRecord, OutcomeRecorder } from './lib/outcomes/outcome-recorder';
export {
  DATA_QITS_DERIVED,
  DATA_QITS_FIELD,
  DATA_QITS_ITEM,
  DATA_QITS_SOURCE,
  itemMark,
  sourceMark,
} from './lib/data-marks/data-marks';
export type { QitsFieldMark, QitsFieldPath } from './lib/data-marks/field-path';
export { QitsEntityList } from './lib/data-marks/qits-entity-list.directive';
export { QitsEntity } from './lib/data-marks/qits-entity.directive';
export { QitsField } from './lib/data-marks/qits-field.directive';
export {
  floatToInt16,
  MIC_CHUNK_BYTES,
  MIC_CHUNK_SAMPLES,
  MIC_TARGET_SAMPLE_RATE,
  MIC_WORKLET_NAME,
  MIC_WORKLET_PROCESSOR_SOURCE,
  Pcm16kResampler,
} from './lib/voice/pcm-resampler';
export {
  AUDIO_FRAME_CLOSE,
  AUDIO_FRAME_DATA,
  AUDIO_FRAME_OPEN,
  AUDIO_FRAME_RESET,
  AUDIO_MAX_CONCURRENT_STREAMS,
  AUDIO_MAX_DATA_PAYLOAD,
  AUDIO_MAX_RESET_REASON_BYTES,
  AUDIO_OUTER_HEADER_BYTES,
  decodeOuterFrame,
  decodeS16LeToFloat32,
  encodeMicwireErr,
  encodeMicwireFrame,
  encodeMicwireOk,
  encodeOuterDataChunks,
  encodeOuterFrame,
  encodeOuterReset,
  matchesMicwirePrefix,
  MICWIRE_FRAME_AUDIO,
  MICWIRE_FRAME_CLEAR,
  MICWIRE_HEADER_BYTES,
  MICWIRE_MAX_ERR_REASON_BYTES,
  MICWIRE_MAX_FRAME_PAYLOAD,
  MICWIRE_MAX_HELLO_LINE_BYTES,
  MICWIRE_MAX_RATE,
  MICWIRE_MIN_RATE,
  MICWIRE_PREFIX,
  MICWIRE_PROTOCOL,
  MicwireSpeakerParser,
  parseSpeakerHello,
  truncateUtf8,
} from './lib/voice/audio-bridge-protocol';
export type {
  MicwireSpeakerEvent,
  OuterAudioFrame,
  OuterAudioFrameKind,
  SpeakerHelloResult,
} from './lib/voice/audio-bridge-protocol';
export {
  AGENT_AUDIO_ENGINE_FACTORY,
  AgentAudioError,
  BrowserAgentAudioEngine,
  classifyMediaError,
  FALLBACK_AUDIO_CONSTRAINTS,
  PREFERRED_AUDIO_CONSTRAINTS,
  QITS_AGENT_AUDIO_ENGINE_FACTORY,
} from './lib/voice/agent-audio-engine';
export type {
  AgentAudioEngine,
  AgentAudioEngineFactory,
  AgentAudioErrorDetails,
  AgentAudioErrorKind,
  ClassifyMediaErrorOptions,
} from './lib/voice/agent-audio-engine';
export { BearerBinaryWebSocket, QITS_AUDIO_WEB_SOCKET } from './lib/voice/audio-socket';
export type { AudioWebSocketFactory, AudioWebSocketLike } from './lib/voice/audio-socket';
export {
  agentAudioSocketUrl,
  AgentVoiceBridge,
  CLAUDE_NO_OPEN_HINT,
  isVoiceLiveHarness,
  MIC_CLASSIFICATION_DELAY_MS,
  NO_OPEN_HINT,
  NO_OPEN_HINT_DELAY_MS,
  SUPERSEDED_ERROR,
  VOICE_LIVE_TRACER_NAME,
  voiceLiveCommands,
} from './lib/voice/agent-voice-bridge';
export type {
  VoiceBridgeStartOptions,
  VoiceBridgeState,
  VoiceBridgeStopOptions,
  VoiceLiveCommands,
  VoiceLiveHarness,
} from './lib/voice/agent-voice-bridge';
export {
  agentRawTerminalSocketUrl,
  sendAgentTerminalCommand,
  TERMINAL_COMMAND_CLOSE_DELAY_MS,
  TERMINAL_COMMAND_TIMEOUT_MS,
} from './lib/voice/terminal-command';
export type { SendAgentTerminalCommandOptions } from './lib/voice/terminal-command';
export { QitsAgentVoiceService } from './lib/voice/agent-voice.service';
export type {
  QitsVoiceSessionOrigin,
  QitsVoiceStartOptions,
  QitsVoiceStopOptions,
} from './lib/voice/agent-voice.service';
export { filterVoiceLiveAgents } from './lib/voice/voice-agents';
export type { QitsListedVoiceAgent, QitsVoiceAgent } from './lib/voice/voice-agents';
