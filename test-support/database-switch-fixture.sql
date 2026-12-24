CREATE SCHEMA rehearsal;
CREATE TABLE rehearsal.fence (
    singleton boolean PRIMARY KEY CHECK(singleton),
    epoch integer NOT NULL CHECK (epoch >= 0),
    writable boolean NOT NULL,
    worker boolean NOT NULL CHECK (NOT worker OR writable)
);
INSERT INTO rehearsal.fence VALUES (true, 0, false, false);
CREATE TABLE rehearsal.record (id text PRIMARY KEY, value text NOT NULL);
INSERT INTO rehearsal.record VALUES ('seed-1', 'вигадана декларація'), ('seed-2', 'вигаданий платеж');
CREATE TABLE rehearsal.access (subject text PRIMARY KEY, allowed boolean NOT NULL);
INSERT INTO rehearsal.access VALUES ('member', true), ('revoked-before-copy', false);
