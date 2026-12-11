/** @type {import('next').NextConfig} */
const nextConfig = {
  // The game owns an AudioContext + WebGL context; double-mounting in dev strict mode just wastes both.
  reactStrictMode: false,
};
export default nextConfig;
