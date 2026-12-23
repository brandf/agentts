# DurableTS core library + thin host CLI (Linear BRA-43).
#   make DQUICKTS=/path/to/dquickts
#   make OUT_DIR=/path/to/scratch
# The checkout must already be built so that libquickjs.a exists, and
# must carry the BRA-42 fork patch (JS_AbandonSuspended).
# Default is the patched minimal tree vendored inside this package
# (vendor/dquickts), installed by ./re-vendor.sh — see BUILDING.md at
# the repo root. The engine tree is NOT modified.
#
# Build outputs go to OUT_DIR (default ./out/), never into the package
# tree: run.sh sets OUT_DIR to a fresh mktemp dir, so a full run leaves
# the staged tree sources-only. `make clean` removes the binary plus
# the legacy in-tree outputs (./durablets, ./out, ./test-runs).
PKGDIR := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))
DQUICKTS ?= $(PKGDIR)/vendor/dquickts
OUT_DIR ?= out

CC ?= cc
CFLAGS ?= -g -O2 -Wall

# BRA-214: the engine source hash baked into the binary
# (`durablets version` prints it). The TS host verifies it before
# delivering a file-backed trap result, so a binary built from
# different (older) source fails loudly instead of crashing on
# resume. Hash of the C host's own sources, in a fixed order.
ENGINE_SOURCE_HASH := $(shell cat src/durablets.c src/durablets.h | sha256sum | cut -d' ' -f1)

durablets: check-engine $(OUT_DIR)/durablets

# Vendor gate (next-slices 2026-12-23 slice 2): fail fast, named,
# when the vendored engine tree is absent or incomplete (e.g. a
# fresh clone where re-vendor.sh has not been run yet, or a tree
# with libquickjs.a but no quickjs.h), instead of dying mid-build
# on a cryptic compiler/linker error. Same required pieces and
# same VENDOR REFUSED wording as the run.sh first-run gate
# (apps/agentts/run.sh; tests/test-vendor-gate.ts pins both).
check-engine:
	@refuse() { \
		echo "VENDOR REFUSED: $$1" >&2; \
		echo "  Install the vendored tree: (cd packages/durablets && ./re-vendor.sh <pinned-commit>) — the pin is in packages/durablets/UPKEEP.md; it installs packages/durablets/vendor/dquickts" >&2; \
		echo "  Or point at an existing patched + built tree: make DQUICKTS=/path/to/dquickts durablets" >&2; \
		echo "  See BUILDING.md at the repo root. Nothing was built or run." >&2; \
		exit 1; \
	}; \
	if [ ! -e "$(DQUICKTS)" ]; then \
		refuse "dquickts vendor tree absent at $(DQUICKTS)"; \
	fi; \
	if [ ! -d "$(DQUICKTS)" ]; then \
		refuse "dquickts vendor tree at $(DQUICKTS) is not a directory"; \
	fi; \
	missing=""; \
	for piece in libquickjs.a quickjs.h; do \
		if [ ! -f "$(DQUICKTS)/$$piece" ] || [ ! -s "$(DQUICKTS)/$$piece" ]; then \
			missing="$$missing $$piece"; \
		fi; \
	done; \
	if [ -n "$$missing" ]; then \
		refuse "dquickts vendor tree at $(DQUICKTS) is incomplete — missing or empty:$$missing"; \
	fi; \
	magic=$$(head -c 8 "$(DQUICKTS)/libquickjs.a" 2>/dev/null); \
	case "$$magic" in \
		'!<arch>'|'!<thin>') ;; \
		*) refuse "dquickts vendor tree at $(DQUICKTS) is incomplete — libquickjs.a is not a readable archive" ;; \
	esac; \
	if ! grep -q "JS_AbandonSuspended" "$(DQUICKTS)/quickjs.h"; then \
		refuse "dquickts vendor tree at $(DQUICKTS) is incomplete — quickjs.h does not declare JS_AbandonSuspended (the BRA-42 patch is missing)"; \
	fi

$(OUT_DIR)/durablets: src/durablets.c src/durablets.h
	mkdir -p "$(OUT_DIR)"
	$(CC) $(CFLAGS) -DENGINE_SOURCE_HASH='"$(ENGINE_SOURCE_HASH)"' -Isrc -I$(DQUICKTS) src/durablets.c $(DQUICKTS)/libquickjs.a -lm -lpthread -ldl -o "$@"

clean:
	rm -f $(OUT_DIR)/durablets durablets
	rm -rf out test-runs

.PHONY: clean durablets check-engine
