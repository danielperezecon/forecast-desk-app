.PHONY: setup dev check test build proof doctor
setup:
	@node -e 'let [major,minor]=process.versions.node.split(".").map(Number); if(major!==24||minor<12)throw Error("Use Node 24.12+ on the 24.x line")'
reference: setup
	node server.ts
test: setup
	node --test core.test.ts api.test.ts tools/client.test.mjs lab/policy.test.ts lab/scenarios.test.ts replay/import.test.ts replay/history.test.ts packaging/samples.test.mjs
build: setup
	@node --check reference/public/app.js
	@node --input-type=module -e 'await import("./server.ts")'
	@node -e 'JSON.parse(require("node:fs").readFileSync("package.json","utf8"))'
proof: setup
	node tools/proof.mjs
check: build test proof
doctor:
	@sh tools/doctor.sh
.PHONY: profile
profile: setup
	node tools/profile.mjs

.PHONY: verify web production browser reference capture demo
export NEXT_TELEMETRY_DISABLED = 1
web dev: setup
	npm run dev
production: setup
	npm run typecheck
	npm run build
browser:
	node tools/browser.mjs
verify: check
	$(MAKE) production
	$(MAKE) browser
capture:
	FD_CAPTURE=1 node tools/browser.mjs
demo:
	node tools/demo.mjs
.PHONY: reel
reel: capture
	node tools/reel.mjs

-include checks.local.mk
