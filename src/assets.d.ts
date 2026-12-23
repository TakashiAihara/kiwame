// Bun's `with { type: "file" }` import returns the asset path as a string.
declare module "*.min.js" {
  const path: string;
  export default path;
}

declare module "*.css" {
  const path: string;
  export default path;
}

declare module "*/app.js" {
  const path: string;
  export default path;
}

declare module "*.svg" {
  const text: string;
  export default text;
}
