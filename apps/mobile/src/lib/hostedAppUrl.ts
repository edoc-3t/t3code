import Constants from "expo-constants";

// app.config.ts validates and registers this same origin for Android and iOS.
const origin: unknown = Constants.expoConfig?.extra?.hostedAppUrl;
export const hostedAppUrl =
  typeof origin === "string" && origin.startsWith("https://") ? origin : undefined;
