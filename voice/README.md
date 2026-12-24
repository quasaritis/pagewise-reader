# Margin voices

The audiobook voices run on the reader's own device. Nothing they read is sent anywhere.

- `engine.html`, `worker.js`: the engine, in a hidden frame and a worker. Player and voice list are in `js/listen.js`.
- `voices/*.bin`: speaker styles from [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache-2.0).
- The model itself (92 MB, Apache-2.0) is downloaded once from [onnx-community/Kokoro-82M-v1.0-ONNX](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) and kept on the device.
- `lib/ort*`: [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.31.1 (MIT).
- `lib/phonemizer.js`: [phonemizer.js](https://github.com/xenova/phonemizer.js) (Apache-2.0), English pronunciation.
- `lib/espeak-ng.*`: [eSpeak NG](https://github.com/espeak-ng/espeak-ng) from the npm package `espeak-ng` 1.0.2 (GPL-3.0-or-later, see `lib/espeak-ng.LICENSE.txt`), Hindi pronunciation.
- `samples/*.mp3`: short previews made with these voices.

`vercel.json` sends `Document-Isolation-Policy` for this folder, which lets the engine use several processor cores.
If the files in `lib` or the model change, raise the store name `margin-voices-1` in both `js/listen.js` and `sw.js`.
