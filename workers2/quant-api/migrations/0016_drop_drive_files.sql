-- quant-api: Google Drive is gone (2026-11-29): its files moved to the archive
-- database (quant-archive, lib/files.js) and this table only held Drive's file ids.
DROP TABLE IF EXISTS drive_files;
