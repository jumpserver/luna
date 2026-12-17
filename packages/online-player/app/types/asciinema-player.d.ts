import "asciinema-player";

declare module "asciinema-player" {
  interface Player {
    // The player's recording metadata includes resolved asciicast markers.
    addEventListener(event: "metadata", handler: (data: { markers?: [number, string][] }) => void): void;
    // Added by patches/asciinema-player@3.17.0.patch.
    setPlaybackRate(rate: number): Promise<boolean | void>;
  }
}
