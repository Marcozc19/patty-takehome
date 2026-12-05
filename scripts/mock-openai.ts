/**
 * Scripted stand-in for the OpenAI Responses API, for testing the builder without a key or spend.
 *   npx tsx scripts/mock-openai.ts   and set OPENAI_BASE_URL=http://localhost:4010/v1 OPENAI_API_KEY=test
 * See scripts/mock-model/server.ts. Not used in production.
 */
import { startMock } from "./mock-model/server";
startMock(4010).then(() => console.log("mock OpenAI on :4010"));
