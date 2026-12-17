// mic-worklet.js: forwards the microphone's samples (channel 0) to the main thread in blocks of
// 512, where mic.js's detector runs.
class MicTap extends AudioWorkletProcessor {
    constructor() {
        super();
        this.buf = new Float32Array(512);
        this.n = 0;
    }
    process(inputs) {
        var ch = inputs[0] && inputs[0][0];
        if (ch) {
            for (var i = 0; i < ch.length; i++) {
                this.buf[this.n++] = ch[i];
                if (this.n === this.buf.length) {
                    this.port.postMessage(this.buf);
                    this.buf = new Float32Array(512);
                    this.n = 0;
                }
            }
        }
        return true;
    }
}
registerProcessor('mic-tap', MicTap);
