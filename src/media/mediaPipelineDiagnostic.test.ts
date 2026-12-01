import { describe, expect, it, vi } from 'vitest';
import { localMediaFailure, LocalMediaValidationError, MediaPipelineTrace } from './mediaPipelineDiagnostic';

describe('media pipeline diagnostics', () => {
  it('classifies local validation without transmitting the input', () => {
    expect(localMediaFailure(new LocalMediaValidationError('MEDIA_LOCAL_ACCOUNT_INVALID')))
      .toEqual({ code: 'MEDIA_LOCAL_ACCOUNT_INVALID' });
    expect(localMediaFailure(new LocalMediaValidationError('MEDIA_LOCAL_MIME_MISMATCH')))
      .toEqual({ code: 'MEDIA_LOCAL_MIME_MISMATCH' });
  });

  it('classifies wrapped IndexedDB failures and never returns raw exception messages', () => {
    const failure = { name: 'BulkError', message: 'private-file.mov', failures: [
      { name: 'QuotaExceededError', message: 'secret path' },
    ] };
    expect(localMediaFailure(failure)).toEqual({ code: 'MEDIA_LOCAL_QUOTA_EXCEEDED', errorName: 'QuotaExceededError' });
    expect(localMediaFailure({ name: 'DataCloneError', message: 'private' }))
      .toEqual({ code: 'MEDIA_LOCAL_DATA_CLONE', errorName: 'DataCloneError' });
    expect(localMediaFailure({ name: 'Error', message: 'secret' }))
      .toEqual({ code: 'MEDIA_LOCAL_STORAGE_FAILED', errorName: 'Error' });
  });

  it('keeps elapsed time and failure reason in an operation-local snapshot', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValueOnce(135)
      .mockReturnValueOnce(150).mockReturnValueOnce(200);
    try {
      const trace = new MediaPipelineTrace();
      trace.start('conversion', 'conversionMs');
      trace.finish();
      trace.start('conversion', 'conversionMs');
      trace.fail('VIDEO_CONVERSION_FAILED');
      expect(trace.snapshot()).toMatchObject({ conversionMs: '85', failureReason: 'VIDEO_CONVERSION_FAILED', pipelineStage: 'conversion' });
      expect(new MediaPipelineTrace().snapshot()).toEqual({});
    } finally { clock.mockRestore(); }
  });
});
