/**
 * sds.js
 * Download a sample from the DRUM over the MIDI Sample Dump Standard.
 *
 * The DRUM reads the sample file through the same filesystem path it plays
 * from, and answers with CANCEL when the file is missing or unreadable. So a
 * download that completes and matches is proof the DRUM can play the sample.
 *
 * Port of `receiveSample` in drum-firmware tools/drumtool/drumtool.js; see the
 * "Sample Transfer" section of drum-firmware drum/README.md for the protocol.
 * While a dump runs, the DRUM is in its file transfer state: audio muted,
 * sequencer stopped, controls ignored.
 */

import { sendMessage } from '../../shared/js/midi.js';

const SDS_CHANNEL = 0x65;
const DUMP_HEADER = 0x01;
const DATA_PACKET = 0x02;
const DUMP_REQUEST = 0x03;
const CANCEL = 0x7D;
const NAK = 0x7E;
const ACK = 0x7F;

// No word from the DRUM for this long means it is gone or stuck.
const RESPONSE_TIMEOUT_MS = 2000;

// The DRUM's own CANCEL always carries packet number 0. Ours carries 0x7F so
// that, should a loopback echo it, shared/js/midi.js's echo filter never
// swallows a CANCEL from the DRUM.
const HOST_CANCEL_PACKET = 0x7F;

function send(bytes) {
  sendMessage([0xF0, 0x7E, SDS_CHANNEL, ...bytes, 0xF7]);
}

/** Abort a dump in progress; the DRUM ignores this when it is idle. */
export function cancelDump() {
  send([CANCEL, HOST_CANCEL_PACKET]);
}

function checksum(packetNum, data) {
  let sum = 0x7E ^ SDS_CHANNEL ^ DATA_PACKET ^ packetNum;
  for (const b of data) sum ^= b;
  return sum & 0x7F;
}

/**
 * Download one sample slot.
 * @param {number} slot  sample number, 0–127
 * @param {AbortSignal} [signal]  abort quietly (no CANCEL sent), e.g. when the
 *   DRUM was unplugged and another one may already be listening
 * @returns {Promise<Uint8Array|null>} 16-bit little-endian PCM, or null when the
 *   DRUM cancelled: the sample file is missing or unreadable
 * @throws on timeout
 */
export function downloadSample(slot, signal) {
  return new Promise((resolve, reject) => {
    let header = null;
    let pcm = null;
    let received = 0;
    let expectedPacket = 0;
    let timer = null;

    const finish = (err, result) => {
      clearTimeout(timer);
      document.removeEventListener('midi-sds', onSds);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(result);
    };

    const resetTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        cancelDump();
        finish(new Error(`no answer from the DRUM for slot ${slot}`));
      }, RESPONSE_TIMEOUT_MS);
    };

    const onSds = e => {
      const msg = e.detail.data;
      if (msg[2] !== SDS_CHANNEL) return;
      const type = msg[3];

      if (type === CANCEL && msg[4] !== HOST_CANCEL_PACKET) {
        finish(null, null);
      } else if (type === DUMP_HEADER) {
        // F0 7E 65 01 sl sh ee pp pp pp gg gg gg …
        const bits = msg[6];
        const words = msg[10] | (msg[11] << 7) | (msg[12] << 14);
        if (bits !== 16) {
          cancelDump();
          finish(new Error(`slot ${slot}: unsupported bit depth ${bits}`));
          return;
        }
        header = { words };
        pcm = new Uint8Array(words * 2);
        send([ACK, 0]);
        resetTimer();
        if (words === 0) finish(null, pcm);
      } else if (type === DATA_PACKET && header) {
        // F0 7E 65 02 nn data×120 checksum F7
        const packetNum = msg[4];
        if (msg.length !== 127) {
          send([NAK, expectedPacket]);
          return;
        }
        const data = msg.subarray(5, 125);
        if (msg[125] !== checksum(packetNum, data)) {
          send([NAK, packetNum]);
          resetTimer();
          return;
        }
        // A packet we already have (our ACK was lost): ACK it again.
        if (packetNum !== expectedPacket) {
          send([ACK, packetNum]);
          resetTimer();
          return;
        }
        // 40 samples of three 7-bit bytes, left-justified, offset binary.
        const view = new DataView(pcm.buffer);
        for (let i = 0; i < 40 && received < pcm.length; i++) {
          const u = (data[i * 3] << 9) | (data[i * 3 + 1] << 2) | (data[i * 3 + 2] >> 5);
          view.setInt16(received, u - 0x8000, true);
          received += 2;
        }
        expectedPacket = (packetNum + 1) & 0x7F;
        send([ACK, packetNum]);
        if (received >= pcm.length) finish(null, pcm);
        else resetTimer();
      }
    };

    const onAbort = () => finish(new DOMException('sample download aborted', 'AbortError'));
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort);
    document.addEventListener('midi-sds', onSds);
    send([DUMP_REQUEST, slot & 0x7F, (slot >> 7) & 0x7F]);
    resetTimer();
  });
}
