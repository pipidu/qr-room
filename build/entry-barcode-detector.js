// Browser entry: re-export barcode-detector ponyfill (native BarcodeDetector when available, else zxing-wasm).
export { BarcodeDetector, prepareZXingModule } from "barcode-detector/ponyfill";
