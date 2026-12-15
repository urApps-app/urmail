-- MCP destructive tool confirmations moved to the standalone urmail-mcp plugin
-- (stored per-mailbox in core:collections@1 with PG RLS + IfVersion CAS).
DROP TABLE IF EXISTS integration.mcp_tool_confirmations;
