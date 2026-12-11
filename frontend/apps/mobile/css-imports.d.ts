// The side-effect stylesheet import in app/_layout.tsx (`import "../global.css"`): NativeWind's
// Metro transformer compiles it. TypeScript 6 checks side-effect imports
// (noUncheckedSideEffectImports), so the module needs a declaration.
declare module "*.css" {}
