# Run inside the night-court repo after `npm ci --ignore-scripts`.
omega="$PWD/node_modules/.bin/omega"
t=$(mktemp -d) && mkdir "$t/home" && cd "$t" || exit 1
echo '{"id":"a","name":"a","model":"mock:none","instructions":"marker"}' > agent.json
echo '{"scheduleId":"nightly","taskId":"a","cadence":"daily"}' > schedule.json
env -i PATH="$PATH" HOME="$t/home" OMEGA_TELEMETRY=0 "$omega" durable-task due-run --spec agent.json \
  --schedule-file schedule.json --run-store runs.sqlite --paused --now 2026-12-22T09:00:00Z --json
# Without OMEGA_TELEMETRY=0 the run also leaves telemetry files in $HOME/.omega and a detached
# `omega` process behind.
