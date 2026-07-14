declare module "prism-media" {
  import { Transform } from "node:stream";

  class OpusDecoder extends Transform {
    constructor(options: { rate: number; channels: number; frameSize: number });
  }

  const prism: {
    opus: {
      Decoder: typeof OpusDecoder;
    };
  };

  export default prism;
}