// Database.schema holding the app's data objects (stage, tables, views, Cortex Search service).
// Must match setup.sql. Change here to deploy against a different location.
export const DATA_SCHEMA = "AI_DOC_HUB.RAG_CORTEX"

// Base tables: written with owner's rights only, after a group-membership check.
export const DOCS_TABLE = `${DATA_SCHEMA}.RAG_DOCUMENTS`
export const CHUNKS_TABLE = `${DATA_SCHEMA}.RAG_CHUNKS`
export const EXTRACTIONS_TABLE = `${DATA_SCHEMA}.RAG_EXTRACTIONS`
export const GROUPS_TABLE = `${DATA_SCHEMA}.APP_GROUPS`

// Views with the IS_ROLE_IN_SESSION(OWNER_ROLE) row access policy: read with caller's rights.
export const DOCS_VIEW = `${DATA_SCHEMA}.RAG_DOCUMENTS_V`
export const CHUNKS_VIEW = `${DATA_SCHEMA}.RAG_CHUNKS_V`
export const EXTRACTIONS_VIEW = `${DATA_SCHEMA}.RAG_EXTRACTIONS_V`

// Cortex Search service over RAG_CHUNKS with OWNER_ROLE as a filter attribute.
export const SEARCH_SERVICE = `${DATA_SCHEMA}.DOC_SEARCH`

// Warehouse for caller's-rights reads. End users often have no default warehouse, so the
// app pins this one (covered by GRANT CALLER USAGE ON WAREHOUSE in setup.sql).
export const APP_WAREHOUSE = "AI_DOC_WH"
