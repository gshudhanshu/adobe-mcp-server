// .jsx files are ExtendScript sources bundled as plain text (esbuild text loader).
declare module "*.jsx" {
  const source: string;
  export default source;
}
