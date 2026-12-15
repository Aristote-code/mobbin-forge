import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export interface ScreenResultItem {
  id: string;
  title: string;
  app_name: string;
  platform: string;
  screen_url: string;
  restricted: boolean;
  patterns: string[];
  elements: string[];
  width?: number;
  height?: number;
}
export interface ScreenResultPage {
  title: string;
  items: ScreenResultItem[];
  page_index: number;
  has_next_page: boolean;
  total?: number;
  total_label?: string;
  tool: string;
  arguments: Record<string, unknown>;
}

export function screenResults(page: ScreenResultPage, text: string): CallToolResult {
  return {
    content: [{ type: "text", text }],
    structuredContent: { ...page },
  };
}
