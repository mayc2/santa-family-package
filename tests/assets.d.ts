declare module "*.sql?raw" {
  const source: string;
  export default source;
}

declare module "*.ttf" {
  const bytes: ArrayBuffer;
  export default bytes;
}

declare module "*.mp3" {
  const bytes: ArrayBuffer;
  export default bytes;
}
