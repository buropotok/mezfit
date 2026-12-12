import { hasCameraFrame, waitForCameraFrame } from './camera-orientation';

/** Record reflected camera pixels once, using the original microphone track. */
export async function createMirroredCameraStream(source: MediaStream, signal: AbortSignal) {
  signal.throwIfAborted();
  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  let frame: number | undefined;
  let stream: MediaStream | undefined;
  const dispose = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    stream?.getVideoTracks().forEach(track => track.stop());
    video.pause();
    video.srcObject = null;
    canvas.width = canvas.height = 0;
  };

  try {
    video.muted = true;
    video.playsInline = true;
    video.srcObject = source;
    const ready = waitForCameraFrame(video, signal, undefined, source);
    void video.play().catch(() => { /* Wait for the first frame or a timeout. */ });
    if (!await ready) throw new Error('Mirrored camera frame unavailable');
    signal.throwIfAborted();

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Mirrored camera canvas unavailable');
    context.translate(canvas.width, 0);
    context.scale(-1, 1);
    let lastTime = -1;
    const draw = () => {
      if (video.currentTime !== lastTime && hasCameraFrame(video, source)) {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        lastTime = video.currentTime;
      }
      frame = requestAnimationFrame(draw);
    };
    stream = canvas.captureStream(30);
    for (const track of source.getAudioTracks()) stream.addTrack(track);
    draw();
    return { stream, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
