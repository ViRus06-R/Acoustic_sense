// Acoustic Sense CI/CD pipeline (declarative). Stages follow Acoustic_Sense_DevOps_Plan.xlsx > Build Order:
//   checkout > install + lint > unit tests > build images > start stack > seed + simulator > Selenium
//   > push images (if a registry is configured) > manual approval > deploy > Grafana/health check
//
// Works from two places:
//   * the app repo (ViRus06-R/Acoustic_sense) after the kit is merged: Script Path = Jenkinsfile
//   * the DevOps repo (faaizkhanM/Acoustic_Sense_DevOps) before that:   Script Path = devops-kit/Jenkinsfile
//     (the Checkout stage clones the app at APP_REF and applies the kit to it)
//
// Agent needs: Docker Engine with the compose plugin, git, and the Jenkins plugins Pipeline, Docker
// Pipeline, Credentials Binding, JUnit, Timestamps (+ SSH Agent only for the optional deploy stage).
//
// Secrets: the test stack gets throw-away random secrets per build (scripts/ci/gen-env.mjs), so CI needs
// no stored database or auth secrets at all. Long-lived secrets are Jenkins credentials, bound only in
// the stage that needs them (masked in the log):
//   acoustic-sense-registry    Username with password   registry login       (optional "Push images")
//   acoustic-sense-deploy-ssh  SSH username with key    demo VM access       (optional "Deploy")
//   acoustic-sense-prod-env    Secret file              production .env      (optional "Deploy")
//   acoustic-sense-ci-env      Secret file              fixed CI .env        (optional, CI_ENV_CREDENTIAL)

pipeline {
  agent any

  options {
    timestamps()
    timeout(time: 60, unit: 'MINUTES')
    buildDiscarder(logRotator(numToKeepStr: '20'))
    disableConcurrentBuilds()
  }

  parameters {
    string(name: 'APP_REPO', defaultValue: 'https://github.com/ViRus06-R/Acoustic_sense.git', description: 'App repository (used only when this runs from the DevOps repo)')
    string(name: 'APP_REF', defaultValue: 'a29c0a8', description: 'App commit/branch the kit is applied to (DevOps-repo mode)')
    string(name: 'REGISTRY', defaultValue: '', description: 'e.g. docker.io/faaizkhanm - empty skips "Push images"')
    string(name: 'DEPLOY_HOST', defaultValue: '', description: 'user@host of the demo VM/EC2 - empty skips approval + deploy')
    string(name: 'CI_ENV_CREDENTIAL', defaultValue: '', description: 'Secret-file credential id with a fixed CI .env (empty = random per build)')
    booleanParam(name: 'RUN_SECURITY_SCANS', defaultValue: false, description: 'SHOULD-ADD: npm audit, pip-audit, Trivy image scan (non-blocking)')
  }

  environment {
    COMPOSE_PROJECT_NAME = "as-ci-${env.BUILD_NUMBER}"
    // Host ports for the throw-away stack (only nginx and grafana/mosquitto on 127.0.0.1 are published).
    HTTP_PORT = '18080'
    HTTPS_PORT = '18443'
    GRAFANA_PORT = '13001'
    MQTT_PORT = '11883'
    SIM_SPEED = '5'
    DOCKER_BUILDKIT = '1'
  }

  stages {
    stage('Checkout') {
      steps {
        checkout scm
        script {
          env.APP_DIR = '.'
          if (!fileExists('package.json') && fileExists('devops-kit/apply-kit.sh')) {
            // DevOps-repo mode: fetch the app and overlay the kit (same result as merging the kit).
            env.APP_DIR = 'app-src'
            sh '''
              rm -rf app-src && git init -q app-src
              git -C app-src fetch -q --depth 1 "$APP_REPO" "$APP_REF"
              git -C app-src checkout -q FETCH_HEAD
              sh devops-kit/apply-kit.sh app-src
            '''
          }
          dir(env.APP_DIR) {
            env.GIT_SHORT = sh(returnStdout: true, script: 'git rev-parse --short HEAD').trim()
            env.APP_TAG = "${env.GIT_SHORT}-b${env.BUILD_NUMBER}"
          }
          echo "App dir: ${env.APP_DIR}  image tag: ${env.APP_TAG}"
        }
      }
    }

    stage('Secret scan') {
      steps {
        dir(env.APP_DIR) { sh 'sh scripts/ci/check-secrets.sh .' }
      }
    }

    stage('Install + lint') {
      parallel {
        stage('Node: lint + typecheck') {
          agent { docker { image 'node:24-bookworm-slim'; reuseNode true } }
          environment { npm_config_cache = "${env.WORKSPACE}/.npm" }
          steps {
            dir(env.APP_DIR) {
              sh 'npm ci --no-audit --no-fund'
              sh 'npm run lint'
              sh 'npx next typegen && npm run typecheck'
            }
          }
        }
        stage('Python: ruff') {
          agent { docker { image 'python:3.12-slim'; reuseNode true } }
          environment { HOME = "${env.WORKSPACE}" }
          steps {
            dir(env.APP_DIR) {
              sh 'python -m pip install -q --user ruff==0.8.4 && python -m ruff check scripts/simulator.py tests/selenium'
            }
          }
        }
      }
    }

    stage('Unit tests') {
      agent { docker { image 'node:24-bookworm-slim'; reuseNode true } }
      environment { npm_config_cache = "${env.WORKSPACE}/.npm" }
      steps {
        dir(env.APP_DIR) {
          // Vitest: domain rules, auth/RBAC guards on real API handlers, MQTT ingestion and the
          // MQTT contract (docs <-> backend schema <-> simulator), env validation.
          sh 'mkdir -p reports && npx vitest run --reporter=default --reporter=junit --outputFile.junit=reports/unit.xml'
        }
      }
      post { always { junit allowEmptyResults: true, testResults: "${env.APP_DIR}/reports/unit.xml" } }
    }

    stage('Security scans (optional)') {
      when { expression { params.RUN_SECURITY_SCANS } }
      steps {
        // SHOULD-ADD hook: reports findings, never blocks the core pipeline.
        catchError(buildResult: 'SUCCESS', stageResult: 'UNSTABLE') {
          dir(env.APP_DIR) {
            sh 'mkdir -p reports && docker run --rm -v "$PWD:/w" -w /w node:24-bookworm-slim npm audit --audit-level=high --omit=dev | tee reports/npm-audit.txt'
            sh 'docker run --rm -v "$PWD:/w" -w /w python:3.12-slim sh -c "pip install -q pip-audit && pip-audit -r tests/selenium/requirements.txt" | tee reports/pip-audit.txt'
          }
        }
      }
    }

    stage('Build Docker images') {
      steps {
        dir(env.APP_DIR) {
          script {
            if (params.CI_ENV_CREDENTIAL?.trim()) {
              withCredentials([file(credentialsId: params.CI_ENV_CREDENTIAL, variable: 'CI_ENV_FILE')]) {
                sh 'cp "$CI_ENV_FILE" .env && chmod 600 .env'
              }
            } else {
              sh 'docker run --rm -u "$(id -u):$(id -g)" -e APP_TAG -v "$PWD:/w" -w /w node:24-bookworm-slim node scripts/ci/gen-env.mjs --ci --force'
            }
          }
          sh 'docker compose config --quiet'
          sh 'docker compose build --pull app'
          sh 'docker image ls "${IMAGE_PREFIX:-acoustic-sense}/app:$APP_TAG"'
        }
      }
    }

    stage('Image scan (optional)') {
      when { expression { params.RUN_SECURITY_SCANS } }
      steps {
        catchError(buildResult: 'SUCCESS', stageResult: 'UNSTABLE') {
          sh 'docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:0.58.1 image --severity HIGH,CRITICAL --exit-code 1 --no-progress "acoustic-sense/app:$APP_TAG"'
        }
      }
    }

    stage('Start stack (docker compose)') {
      steps {
        dir(env.APP_DIR) {
          sh 'docker compose up -d --wait --wait-timeout 300'
          sh 'docker compose ps'
        }
      }
    }

    stage('Seed data + simulator') {
      steps {
        dir(env.APP_DIR) {
          sh 'docker compose exec -T app npm run seed -- --reset'
          sh 'docker compose exec -T app node scripts/ci/configure-stack.mjs'
          sh 'docker compose restart app && docker compose up -d --wait --wait-timeout 180 app nginx'
          sh 'docker compose --profile sim up -d simulator'
          // Wait until the simulator's MQTT messages reach the database through Mosquitto + ingestion.
          sh '''
            for i in $(seq 1 40); do
              n=$(docker compose exec -T db psql -U postgres -d acoustic_sense -tAc \
                  "SELECT count(*) FROM telemetry WHERE received_at > now() - interval '2 minutes'")
              echo "fresh telemetry rows: $n"; [ "${n:-0}" -gt 0 ] && exit 0; sleep 3
            done
            echo "no telemetry arrived from the simulator"; docker compose logs --tail 50 simulator app mosquitto; exit 1
          '''
        }
      }
    }

    stage('Selenium tests (RBAC)') {
      steps {
        dir(env.APP_DIR) {
          sh 'mkdir -p reports && HOST_UID=$(id -u) HOST_GID=$(id -g) docker compose --profile e2e run --rm e2e'
        }
      }
      post { always { junit allowEmptyResults: true, testResults: "${env.APP_DIR}/reports/selenium.xml" } }
    }

    stage('Push images') {
      when { expression { params.REGISTRY?.trim() } }
      steps {
        withCredentials([usernamePassword(credentialsId: 'acoustic-sense-registry', usernameVariable: 'REG_USER', passwordVariable: 'REG_PASS')]) {
          sh '''
            echo "$REG_PASS" | docker login -u "$REG_USER" --password-stdin "${REGISTRY%%/*}"
            docker tag "acoustic-sense/app:$APP_TAG" "$REGISTRY/app:$APP_TAG"
            docker push "$REGISTRY/app:$APP_TAG"
            docker logout "${REGISTRY%%/*}"
          '''
        }
      }
    }

    stage('Approve deploy') {
      when { allOf { expression { params.DEPLOY_HOST?.trim() }; anyOf { branch 'main'; expression { env.BRANCH_NAME == null } } } }
      steps {
        timeout(time: 30, unit: 'MINUTES') {
          input message: "Deploy acoustic-sense ${env.APP_TAG} to ${params.DEPLOY_HOST}?", ok: 'Deploy', submitter: 'faaizkhanM,ViRus06-R'
        }
      }
    }

    stage('Deploy (staged hook)') {
      when { allOf { expression { params.DEPLOY_HOST?.trim() }; anyOf { branch 'main'; expression { env.BRANCH_NAME == null } } } }
      steps {
        // SHOULD-ADD hook: copy compose files + production .env to the VM and restart with the new tag.
        // The production .env sets IMAGE_PREFIX=<REGISTRY> so the VM pulls the image pushed above.
        dir(env.APP_DIR) {
          sshagent(credentials: ['acoustic-sense-deploy-ssh']) {
            withCredentials([file(credentialsId: 'acoustic-sense-prod-env', variable: 'PROD_ENV')]) {
              sh '''
                tar -czf deploy.tgz docker-compose.yml nginx mosquitto grafana db
                scp -o StrictHostKeyChecking=accept-new deploy.tgz "$DEPLOY_HOST:acoustic-sense.tgz"
                scp -o StrictHostKeyChecking=accept-new "$PROD_ENV" "$DEPLOY_HOST:acoustic-sense.env"
                ssh "$DEPLOY_HOST" "mkdir -p acoustic-sense && tar -xzf acoustic-sense.tgz -C acoustic-sense \
                  && mv acoustic-sense.env acoustic-sense/.env && chmod 600 acoustic-sense/.env \
                  && cd acoustic-sense && APP_TAG=$APP_TAG docker compose pull && APP_TAG=$APP_TAG docker compose up -d --no-build --wait"
              '''
            }
          }
        }
      }
    }

    stage('Health + Grafana check') {
      steps {
        // App /api/health is part of the core check; the Grafana part is a SHOULD-ADD and only marks UNSTABLE.
        dir(env.APP_DIR) {
          sh 'docker compose exec -T nginx wget -qO- --no-check-certificate https://127.0.0.1/api/health'
          catchError(buildResult: 'SUCCESS', stageResult: 'UNSTABLE') {
            sh '''
              docker compose exec -T grafana sh -c '
                wget -qO- http://127.0.0.1:3000/api/health &&
                auth=$(printf "%s:%s" "$GF_SECURITY_ADMIN_USER" "$GF_SECURITY_ADMIN_PASSWORD" | base64) &&
                wget -qO- --header "Authorization: Basic $auth" http://127.0.0.1:3000/api/datasources/uid/acoustic-sense-pg/health &&
                wget -qO- --header "Authorization: Basic $auth" "http://127.0.0.1:3000/api/search?query=Acoustic%20Sense" | grep -q acoustic-sense-health'
            '''
          }
        }
      }
    }
  }

  post {
    always {
      dir(env.APP_DIR ?: '.') {
        sh '''
          mkdir -p reports
          docker compose --profile sim --profile e2e logs --no-color > reports/compose.log 2>&1 || true
          docker compose --profile sim --profile e2e down -v --remove-orphans || true
          rm -f .env
        '''
        archiveArtifacts allowEmptyArchive: true, artifacts: 'reports/**'
      }
    }
  }
}
