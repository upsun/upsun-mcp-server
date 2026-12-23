<?php

// Blackfire names no transaction of a plain script; the e2e cases that read a transaction need one.
if (class_exists('BlackfireProbe')) {
    \BlackfireProbe::setTransactionName('mcp-e2e-fixture');
}
echo "MCP e2e fixture\n";
