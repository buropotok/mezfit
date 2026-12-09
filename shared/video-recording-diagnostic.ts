import { APP_ERROR_CODES } from './app-error-codes';

/** Public protocol for privacy-limited video and media diagnostics. */
export const AVC_MP4_MIME_TYPES = [
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4;codecs=avc1.42001F,mp4a.40.2',
  'video/mp4;codecs=avc1',
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4;codecs=avc1.4D401F',
  'video/mp4;codecs=avc1.640028',
  'video/mp4;codecs=avc3.42E01E',
  'video/mp4;codecs=avc1.424028,mp4a.40.2',
] as const;

export const VIDEO_RECORDING_MIME_TYPES = [
  ...AVC_MP4_MIME_TYPES,
  'video/mp4',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm',
] as const;

export const MEDIA_DIAGNOSTIC_ERROR_CODES = [
  APP_ERROR_CODES.MEDIA_PHOTO_DECODE_FAILED,
  APP_ERROR_CODES.MEDIA_VIDEO_DECODE_FAILED,
  APP_ERROR_CODES.MEDIA_VIDEO_METADATA_INVALID,
  APP_ERROR_CODES.MEDIA_VIDEO_FRAME_INVALID,
  APP_ERROR_CODES.MEDIA_VIDEO_PREPARATION_FAILED,
  APP_ERROR_CODES.MEDIA_CHECK_TIMEOUT,
  APP_ERROR_CODES.MEDIA_REVIEW_PLAYBACK_FAILED,
  APP_ERROR_CODES.MEDIA_REVIEW_INSPECTION_FAILED,
  APP_ERROR_CODES.MEDIA_REVIEW_TRIM_FAILED,
  APP_ERROR_CODES.MEDIA_SEND_NETWORK_SIGNER,
  APP_ERROR_CODES.MEDIA_SEND_NETWORK_PUT,
  APP_ERROR_CODES.MEDIA_SEND_NETWORK_HEAD,
  APP_ERROR_CODES.MEDIA_SEND_NETWORK_OTHER,
  APP_ERROR_CODES.MEDIA_SEND_TIMEOUT,
  APP_ERROR_CODES.MEDIA_SEND_AUTH,
  APP_ERROR_CODES.MEDIA_SEND_SIGNER_UNAVAILABLE,
  APP_ERROR_CODES.MEDIA_SEND_STORAGE_HTTP,
  APP_ERROR_CODES.MEDIA_SEND_STORAGE_UNKNOWN,
  APP_ERROR_CODES.MEDIA_SEND_LOCAL_SAVE,
  APP_ERROR_CODES.MEDIA_SEND_MESSAGE,
  APP_ERROR_CODES.MEDIA_VOICE_UNSUPPORTED,
  APP_ERROR_CODES.MEDIA_VIDEO_NOTE_INVALID,
  APP_ERROR_CODES.VOICE_CAPTURE_UNAVAILABLE,
  APP_ERROR_CODES.VOICE_PERMISSION_DENIED,
  APP_ERROR_CODES.VOICE_CAPTURE_FAILED,
  APP_ERROR_CODES.VOICE_RECORD_FAILED,
  APP_ERROR_CODES.VOICE_RECORD_EMPTY,
  APP_ERROR_CODES.VOICE_RECORD_START_FAILED,
  APP_ERROR_CODES.VOICE_RECORD_STOP_FAILED,
] as const;

/** Diagnostic-only subcodes; the public/legacy UI support codes remain stable. */
export const MEDIA_PIPELINE_DIAGNOSTIC_CODES = [
  'VIDEO_ENCODER_UNAVAILABLE', 'AUDIO_ENCODER_UNAVAILABLE',
  'VIDEO_CONVERSION_INVALID', 'VIDEO_CONVERSION_FAILED', 'VIDEO_OUTPUT_EMPTY',
  'VIDEO_COMPRESSION_INSUFFICIENT', 'VIDEO_OUTPUT_TRACKS_INVALID',
  'VIDEO_OUTPUT_DIMENSIONS_INVALID', 'VIDEO_OUTPUT_DURATION_INVALID', 'VIDEO_OUTPUT_FPS_INVALID',
  'VIDEO_OUTPUT_ORIENTATION_INVALID', 'VIDEO_PROFILE_PLAYBACK_UNSUPPORTED',
  'VIDEO_SOURCE_READ_FAILED', 'VIDEO_SOURCE_DIMENSIONS_INVALID', 'VIDEO_SOURCE_DECODER_UNAVAILABLE',
  'VIDEO_PREVIEW_FRAME_FAILED', 'VIDEO_PREVIEW_ENCODE_FAILED', 'VIDEO_PREPARATION_TIMEOUT',
  'VIDEO_ATTACHMENT_KEY_FAILED', 'VIDEO_EXPORT_COPY_UNAVAILABLE', 'VIDEO_EXPORT_EMPTY', 'VIDEO_EXPORT_FAILED',
  'MEDIA_LOCAL_ACCOUNT_INVALID', 'MEDIA_LOCAL_METADATA_INVALID', 'MEDIA_LOCAL_MIME_MISMATCH',
  'MEDIA_LOCAL_SIZE_MISMATCH', 'MEDIA_LOCAL_PREVIEW_MISSING', 'MEDIA_LOCAL_REPLICA_MISMATCH',
  'MEDIA_LOCAL_QUOTA_EXCEEDED', 'MEDIA_LOCAL_DATA_CLONE', 'MEDIA_LOCAL_TRANSACTION_INACTIVE',
  'MEDIA_LOCAL_ABORT', 'MEDIA_LOCAL_INVALID_STATE', 'MEDIA_LOCAL_DB_OPEN_FAILED',
  'MEDIA_LOCAL_DB_UNAVAILABLE', 'MEDIA_LOCAL_STORAGE_FAILED', 'MEDIA_LOCAL_BIND_FAILED',
  'MEDIA_PIPELINE_PREPARED', 'MEDIA_PIPELINE_COMPLETED',
] as const;

export type MediaPipelineDiagnosticCode = typeof MEDIA_PIPELINE_DIAGNOSTIC_CODES[number];

export const VIDEO_RECORDING_ERROR_CODES = [
  'UNSUPPORTED_MP4_AVC', 'MEDIA_API_UNAVAILABLE', 'CAMERA_ACCESS_FAILED',
  'CAMERA_INTERRUPTED', 'CAMERA_PREVIEW_NOT_READY', 'CAMERA_ORIENTATION',
  'CAMERA_ORIENTATION_FALLBACK', 'CAMERA_PROFILE_READY',
  'RECORDER_START_FAILED', 'RECORDER_RUNTIME_FAILED', 'RECORDER_STOP_FAILED',
  'RECORDER_STOP_TIMEOUT', 'RECORDING_VALIDATION_TIMEOUT',
  'RECORDER_INTERRUPTED', 'RECORDING_EMPTY', 'RECORDED_FORMAT_INVALID',
  'RECORDER_MIME_ATTEMPT_FAILED',
  'WEBM_AUTO_FALLBACK', 'WEBM_RUNTIME_FALLBACK', 'WEBM_FORCED_MODE',
  'WEBM_EXACT_TRIM_FAILED', 'WEBM_KEYFRAME_FALLBACK', 'WEBM_TRIM_FAILED',
  'WEBM_TRIM_INSPECTION_FAILED',
  ...MEDIA_DIAGNOSTIC_ERROR_CODES,
  ...MEDIA_PIPELINE_DIAGNOSTIC_CODES,
] as const;

export const VIDEO_RECORDING_DEVICE_FIELDS = [
  // Put the diagnostic stage and measurements before long environment fields.
  'failureReason', 'mediaKind', 'pipelineStage', 'hardwareAccelerationMode',
  'sourceMimeType', 'sourceVideoCodec', 'sourceAudioCodec',
  'sourceSizeBytes', 'sourceWidth', 'sourceHeight', 'sourceFps', 'sourceDurationMs',
  'outputMimeType', 'outputVideoCodec', 'outputAudioCodec',
  'outputSizeBytes', 'outputWidth', 'outputHeight', 'outputFps', 'outputDurationMs',
  'targetVideoBitrate', 'targetAudioBitrate', 'compressionRequired', 'mp4Attempt', 'webmAttempt',
  'analysisMs', 'capabilityMs', 'conversionInitMs', 'conversionMs',
  'mp4ConversionInitMs', 'mp4ConversionMs', 'webmConversionInitMs', 'webmConversionMs',
  'outputCheckMs', 'previewMs',
  'preparationMs', 'remuxMs', 'localSaveMs', 'draftMs', 'uploadMs', 'publishMs', 'sendMs',
  'videoDecoder', 'audioEncoder', 'audioDecoder', 'indexedDB', 'storageEstimate', 'storageQuotaBytes',
  'storageUsageBytes', 'deviceModel', 'osVersion', 'browserVersion', 'browserPlatform',
  'preferredFormat', 'selectedFormat', 'selectedCodec', 'videoCodec', 'audioCodec',
  'attemptedFormat', 'failingMimeType', 'trimFallbackCause', 'trimRequested', 'trimActual',
  'errorName', 'recorderMimeType', 'recordingSizeBytes', 'recordingDurationMs',
  'recorderVideoBitsPerSecond',
  'userAgent', 'platform', 'telegramPlatform', 'telegramVersion',
  'androidWebView', 'browserBrands', 'language', 'screen', 'viewport',
  'pixelRatio', 'colorDepth', 'touchPoints', 'deviceMemory', 'cpuThreads',
  'networkType', 'networkRtt', 'networkDownlink', 'secureContext',
  'mediaRecorder', 'isTypeSupported', 'getUserMedia', 'mediaDevices',
  'videoEncoder', 'mediaCapabilities', 'supportedConstraints',
  'mediaMimeType', 'mediaSizeBytes', 'mediaErrorCode', 'mediaReadyState',
  'mediaNetworkState', 'mediaUploadStage', 'mediaUploadStatus',
  'cameraWidth', 'cameraHeight', 'cameraFrameRate', 'cameraFacingMode',
  'cameraRequestedSize', 'cameraPreviewSize', 'cameraFallbackResult',
  'cameraRequestedFacing', 'cameraAcquisition', 'cameraRecovery',
  'cameraInitialSize', 'cameraInitialFps',
  'cameraAcquisitionMs', 'cameraFirstFrameMs', 'cameraNegotiationMs', 'cameraReadyMs', 'cameraStartMs',
] as const;

export type VideoHardwareAccelerationMode = 'no-preference' | 'prefer-hardware';

export function isVideoHardwareAccelerationMode(value: unknown): value is VideoHardwareAccelerationMode {
  return value === 'no-preference' || value === 'prefer-hardware';
}

export type VideoRecordingErrorCode = typeof VIDEO_RECORDING_ERROR_CODES[number];
export type VideoRecordingProfile = 'circle' | 'portrait' | 'landscape' | 'media' | 'voice';
export type VideoRecordingDiagnostic = {
  errorCode: VideoRecordingErrorCode;
  profile: VideoRecordingProfile;
  mimeSupport: Record<string, 'yes' | 'no' | 'unavailable'>;
  device: Partial<Record<Exclude<typeof VIDEO_RECORDING_DEVICE_FIELDS[number], 'hardwareAccelerationMode'>, string>> & {
    hardwareAccelerationMode?: VideoHardwareAccelerationMode;
  };
};
