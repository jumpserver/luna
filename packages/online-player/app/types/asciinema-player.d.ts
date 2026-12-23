import "asciinema-player";

declare module "asciinema-player" {
  interface Player {
    // The player's recording metadata includes resolved asciicast markers. A method so it merges as an
    // overload with the upstream declaration.
    // oxlint-disable-next-line typescript/method-signature-style
    addEventListener(event: "metadata", handler: (data: { markers?: [number, string][] }) => void): void;
    // Added by patches/asciinema-player@3.17.0.patch.
    setPlaybackRate: (rate: number) => Promise<boolean | void>;
  }
}
