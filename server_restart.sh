#!/bin/bash
# Restart ISMS Builder server (kills existing process, starts fresh, tails log)
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)
if [ "$NODE_MAJOR" != "26" ]; then
  echo "Node.js 26 LTS ist erforderlich (gefunden: $(node --version 2>/dev/null || echo unbekannt))."
  exit 1
fi

pkill -f "node server/index.js" 2>/dev/null; sleep 1
node server/index.js &>/tmp/isms-server.log &
sleep 2 && cat /tmp/isms-server.log
