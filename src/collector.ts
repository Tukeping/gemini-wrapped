// Data collector - reads Gemini CLI storage and returns raw data

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import os from "node:os";

const GEMINI_DATA_PATH = join(os.homedir(), ".gemini");
const GEMINI_TMP_PATH = join(GEMINI_DATA_PATH, "tmp");

export interface GeminiUsageEvent {
  timestamp: string;
  model: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
}

export interface GeminiUsageData {
  events: GeminiUsageEvent[];
  dailyActivity: Map<string, number>;
  totalMessages: number;
  totalSessions: number;
  projects: Set<string>;
  earliestSessionDate: Date | null;
}

export async function checkGeminiDataExists(): Promise<boolean> {
  try {
    const info = await stat(GEMINI_TMP_PATH);
    return info.isDirectory();
  } catch {
    return false;
  }
}

async function recursiveListFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...(await recursiveListFiles(fullPath)));
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
  } catch {
    // Ignore errors
  }
  return files;
}

export async function listGeminiSessionFiles(year: number): Promise<string[]> {
  // Gemini CLI stores sessions in ~/.gemini/tmp/<hash>/chats/session-*.json
  const sessionFiles: string[] = [];
  try {
    const projectDirs = await readdir(GEMINI_TMP_PATH, { withFileTypes: true });
    for (const projectDir of projectDirs) {
      if (!projectDir.isDirectory()) continue;
      
      const chatsPath = join(GEMINI_TMP_PATH, projectDir.name, "chats");
      try {
        const chatEntries = await readdir(chatsPath, { withFileTypes: true });
        for (const chatEntry of chatEntries) {
          if (chatEntry.isFile() && chatEntry.name.startsWith("session-") && chatEntry.name.endsWith(".json")) {
            // We'll filter by year during collection to be more efficient if needed, 
            // but for now let's just collect all and filter later.
            sessionFiles.push(join(chatsPath, chatEntry.name));
          }
        }
      } catch {
        // chats directory might not exist
      }
    }
  } catch {
    return [];
  }
  return sessionFiles;
}

export async function getGeminiFirstPromptTimestamp(): Promise<number | null> {
  // For Gemini CLI, we can find the earliest session file
  const files = await listGeminiSessionFiles(0); // year 0 to get all
  let minTs: number | null = null;
  
  for (const file of files) {
    try {
      const content = await readFile(file, "utf8");
      const session = JSON.parse(content);
      const ts = new Date(session.startTime).getTime() / 1000;
      if (minTs === null || ts < minTs) {
        minTs = ts;
      }
    } catch {
      continue;
    }
  }
  return minTs;
}

export async function collectGeminiUsageData(year: number): Promise<GeminiUsageData> {
  const files = await listGeminiSessionFiles(year);
  const events: GeminiUsageEvent[] = [];
  const dailyActivity = new Map<string, number>();
  const projects = new Set<string>();
  let totalMessages = 0;
  let earliestSessionDate: Date | null = null;

  for (const filePath of files) {
    try {
      const content = await readFile(filePath, "utf8");
      const session = JSON.parse(content);

      if (session.projectHash) {
        projects.add(session.projectHash);
      }

      const sessionStartTime = new Date(session.startTime);
      if (sessionStartTime.getFullYear() !== year && year !== 0) {
        continue;
      }

      if (!earliestSessionDate || sessionStartTime < earliestSessionDate) {
        earliestSessionDate = sessionStartTime;
      }

      if (!session.messages || !Array.isArray(session.messages)) {
        continue;
      }

      for (const message of session.messages) {
        if (message.type === "user") {
          totalMessages += 1;
          const timestamp = message.timestamp;
          if (timestamp) {
            const dateKey = formatDateKey(new Date(timestamp));
            dailyActivity.set(dateKey, (dailyActivity.get(dateKey) || 0) + 1);
          }
        } else if (message.type === "gemini") {
          const tokens = message.tokens;
          if (tokens) {
            events.push({
              timestamp: message.timestamp,
              model: message.model || "unknown",
              inputTokens: tokens.input || 0,
              cachedInputTokens: tokens.cached || 0,
              outputTokens: tokens.output || 0,
              reasoningOutputTokens: tokens.thoughts || 0,
              totalTokens: tokens.total || ( (tokens.input || 0) + (tokens.output || 0) ),
            });
          }
        }
      }
    } catch (err) {
      console.error(`Error parsing session file ${filePath}:`, err);
    }
  }

  events.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  return {
    events,
    dailyActivity,
    totalMessages,
    totalSessions: files.length,
    projects,
    earliestSessionDate,
  };
}

function formatDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}