# Common commands for Tranzscriber. Run `make` or `make help` for the list.
# Details and background: docs/development.md

API_URL    ?= http://localhost:8787
KUBECONFIG := $(CURDIR)/.dev/kubeconfig
KUBECTL    := KUBECONFIG=$(KUBECONFIG) kubectl -n tranzscriber
ENGINE     ?= whisper
MODEL      ?= base.en
WORKER_ENV := -e TZ_TOKEN_FILE=/secrets/worker-token.txt -e TZ_IDENTITY_FILE=/secrets/pool-identity.txt

.DEFAULT_GOAL := help
.PHONY: help install setup build dev dev-web worker \
        check typecheck test test-worker smoke smoke-fake e2e cluster-test \
        cluster-up cluster-promote cluster-push cluster-status cluster-logs \
        cluster-shell cluster-stop cluster-start cluster-down clean

help: ## Show this list
	@awk 'BEGIN {FS = ":.*## "} \
	  /^##@/ {printf "\n%s\n", substr($$0, 5)} \
	  /^[a-z0-9-]+:.*## / {printf "  make %-16s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

##@ Setup

install: ## Install JavaScript dependencies
	pnpm install

setup: install ## First-time setup: local keys, worker token and database (safe to repeat)
	node scripts/dev-setup.mjs

build: ## Build the web interface (the control plane serves the built files)
	pnpm --filter @tranzscriber/web build

##@ Run locally

dev: build ## Run the control plane and interface at http://localhost:8787
	cd apps/api && pnpm exec wrangler dev --env dev --port 8787

dev-web: ## Run the interface with hot reload at http://localhost:5173 (needs `make dev` too)
	pnpm --filter @tranzscriber/web dev

worker: ## Run a worker as a plain container (ENGINE=fake for the placeholder engine, MODEL=tiny.en to change model)
	docker build -q -t tzworker:dev apps/worker
	docker run --rm --cpus 2 --memory 1536m --read-only \
	  --tmpfs /work:mode=1777 --tmpfs /spool:mode=1777 --tmpfs /tmp \
	  -v "$(CURDIR)/.dev":/secrets:ro -p 127.0.0.1:8080:8080 \
	  -e TZ_API_URL=http://host.docker.internal:8787 -e TZ_ENGINE=$(ENGINE) -e TZ_MODEL=$(MODEL) $(WORKER_ENV) tzworker:dev

##@ Check and test

check: typecheck test test-worker ## Everything that needs no running services

typecheck: ## Type-check all TypeScript packages
	pnpm -r typecheck

test: ## Unit and integration tests (control plane, client, interface)
	pnpm -r test

test-worker: ## Worker tests (JUnit), run inside its image build; no local JDK needed
	docker build -q --target test apps/worker

smoke: ## End-to-end test with real speech, no browser (needs `make dev` and `make worker`)
	cd apps/smoke && SMOKE_EXPECT="ask not what your country can do for you" node src/smoke.ts $(API_URL) samples/jfk.wav
	cd apps/smoke && SMOKE_EXPECT="the celebrated doctor" SMOKE_MIN_WORDS=470 node src/smoke.ts $(API_URL) samples/librispeech-4350-10919.webm

smoke-fake: ## The same with random bytes (needs `make dev` and `make worker ENGINE=fake`)
	cd apps/smoke && node src/smoke.ts $(API_URL)

e2e: ## Browser tests in Chrome (needs `make dev` and `make worker ENGINE=fake`)
	cd apps/web && pnpm exec playwright test

cluster-test: ## Deploy to a throwaway k3d cluster and assert the security policies (needs `make dev`)
	scripts/ci-cluster-test

##@ Mac cluster (K3s in a Lima VM, deployed by Flux)

cluster-up: ## Create or start the VM, install K3s and Flux, bootstrap the namespace
	scripts/mac-cluster up

cluster-promote: ## Build the worker image, pin its digest and roll it out through Flux
	scripts/mac-cluster promote

cluster-push: ## Push the manifests in deploy/k8s as they are and reconcile
	scripts/mac-cluster push

cluster-status: ## What Flux has applied and what is running
	scripts/mac-cluster status

cluster-logs: ## Follow the worker's logs
	$(KUBECTL) logs deploy/worker -f

cluster-shell: ## Open a shell on the cluster node
	limactl shell tz

cluster-stop: ## Stop the VM and keep its disk (gives back 4 GB of memory)
	limactl stop tz

cluster-start: ## Start the stopped VM; K3s, Flux and the worker come back on their own
	limactl start tz

cluster-down: ## Delete the VM and the local registry (asks first)
	@printf 'Delete the tz VM and the tz-registry container? [y/N] ' && read answer && [ "$$answer" = y ]
	scripts/mac-cluster down

##@ Housekeeping

clean: ## Remove build output and test results (keeps dependencies, keys and the local database)
	rm -rf apps/web/dist apps/web/test-results apps/web/playwright-report
