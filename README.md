# Upsun MCP Server

A Model Context Protocol (MCP) server that provides comprehensive integration with the [Upsun](https://upsun.com/) cloud platform. This server exposes Upsun's APIs as MCP tools, enabling AI assistants like Claude to manage cloud infrastructure, deployments, and applications.

## 🚀 Hosted MCP Server Available

**The Upsun MCP server is hosted and ready to use at: https://mcp.upsun.com/mcp**

You don't need to install or run anything locally unless you're developing or customizing the server. Simply configure your MCP client to connect to the hosted service.

## ⚠️ Beta Release Notice

**This is a beta release** that defaults to **read-only operations** for safety. Write operations (creating, modifying, deleting resources) are disabled by default and can be enabled by configuring the matching header.

## Features

### 🔧 Project Management
- **create-project**: Create new Upsun projects within organizations
- **delete-project**: Permanently delete projects and all resources
- **info-project**: Get detailed project information and metadata
- **list-project**: List projects in an organization. Supports pagination via `page_size` for the first page and `page_link` with `links.next.href` or `links.previous.href` to follow pages.

### 🌍 Environment Management
- **activate-environment**: Activate inactive environments. Use `resume-environment` for a paused one.
- **deactivate-environment**: Permanently destroy the services and data of an environment, and keep its Git branch. The default environment is refused.
- **delete-environment**: Permanently delete inactive environments, with their Git branch. Deactivate an active or paused one first.
- **get-environment-deployment**: List the apps, workers, tasks, services and routes of the current deployment
- **get-environment-urls**: Get the URLs of the current deployment of an environment, with the route type and primary flag of each URL
- **info-environment**: Get environment details and status
- **list-environment**: List all environments in a project
- **merge-environment**: Merge environment changes to parent
- **pause-environment**: Pause active environments
- **redeploy-environment**: Trigger new deployments
- **resume-environment**: Resume paused environments

### 🏢 Organization Management
- **create-organization**: Create an organization
- **delete-organization**: Delete an organization
- **info-organization**: Get organization details
- **list-organization**: List accessible organizations. Supports pagination via `page_size` for the first page and `page_link` with `links.next.href` or `links.previous.href` to follow pages.

### 📊 Activity & Monitoring
- **cancel-activity**: Cancel a running or pending activity
- **get-activity**: Get the details of an activity
- **get-activity-log**: Get the log of an activity, such as a deployment
- **list-activity**: List the activities of a project. Filter with `environment_name` and `type`, and page with `count` and `starts_at` (the `created_at` of the last activity of the previous page).

### 🔭 Observability
- **get-environment-observability**: Get the Observability entrypoint of an environment, with `services` and `available_tools`. Call it first.
- **get-environment-log-overview**: Get the log severity counts per time slot of an environment
- **query-environment-log**: Get the log entries of an environment, 100 per page. Use `_cursor` as `cursor` to get the next page. Each entry has only the fields an agent reads; `full: true` returns all fields.
- **get-environment-http-breakdown**: Get the HTTP traffic of an environment, grouped by URL, IP or user agent
- **get-environment-resources**: Get the resources (CPU, memory, disk, pressure) of an environment or of one service
- **get-environment-server-metrics**: Get the Blackfire server metrics or the PHP caches of an environment
- **get-environment-transactions**: Get the Blackfire transactions of an environment with their cost
- **get-environment-top-spans**: Get the Blackfire spans with the highest cost, for all transactions or one `transaction`
- **list-environment-profiles**: List the Blackfire profiles of an environment, with `blackfire_url`. Use `page` and `pages` to get the next page.
- **get-environment-profile-recommendations**: Get the Blackfire recommendations of an environment, each with its `profile_uuid`
- **get-environment-profile**: Get one Blackfire profile: its summary, call graph, timeline or subprofiles
- **create-blackfire-profile**: Create a Blackfire profile of one `GET` or `HEAD` request to a route of an environment, as `blackfire curl` does. Returns the profile `uuid` for `get-environment-profile`. Each call counts in the daily profile quota of the environment owner.
- **create-blackfire-profile-unsafe**: The same for one `POST`, `PUT`, `PATCH` or `DELETE` request, with an optional body. Only with `enable-write`.
- **list-continuous-profiling-apps**: List the applications that send continuous profiling data, with their profile types
- **get-continuous-profiling-filters**: Get the filter values of the continuous profiling data of an application
- **get-continuous-profiling-timeline**: Get the continuous profiling timeline of an application
- **get-continuous-profiling-merge**: Get the functions with the highest cost in the merged profile of an application, with `coverage`, or the DOT call graph

### 🔐 Security & Access
- **add-sshkey**: Add an SSH key to the Upsun account
- **delete-sshkey**: Delete an SSH key from the Upsun account

### 🌐 Networking & Domains
- **add-domain**: Add custom domains
- **delete-domain**: Remove domains
- **get-domain**: Get the details of a domain
- **list-domain**: List all domains
- **update-domain**: Set whether a domain is the project default

### 🛣️ Routing
- **get-route**: Get a route of the current deployment (the primary route by default)
- **list-route**: List the routes of the current deployment, keyed by URL

### 🔒 SSL/TLS Certificates
- **add-certificate**: Add SSL certificates
- **delete-certificate**: Remove certificates
- **get-certificate**: Get the details of an SSL/TLS certificate
- **list-certificate**: List all certificates

### 💾 Backup Management
- **create-backup**: Create environment backups
- **delete-backup**: Delete a backup
- **get-backup**: Get the details of a backup
- **list-backup**: List available backups
- **restore-backup**: Restore from backups

### 🔧 Configuration
- **generate-config**: Create Upsun project configuration templates

## Prerequisites

### Upsun API Token (Required)

You **must** have a valid Upsun API token to use this MCP server. Follow these steps:

1. Go to the [Upsun Console](https://console.upsun.com/)
2. Navigate to your account settings
3. Create an API token following the [official documentation](https://docs.upsun.com/administration/cli/api-tokens.html#2-create-an-api-token)
4. Copy the token for configuration

### Enabling Write Operations

By default, this beta release only allows read operations. To enable write operations (create, update, delete), you need to add an extra header include write permissions when setting up your MCP client.

**⚠️ Warning**: Write operations are permanent and can delete resources. Use with caution in production environments.

```
"enable-write": "true"
```

## Using the Hosted MCP Server

### MCP Client Configuration

Add the Upsun MCP server to your MCP client configuration using the direct HTTP transport:

```json
{
  "servers": {
    "upsun": {
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

## Installation instructions

Set up the Upsun MCP Server in under a minute:

1. Get your API token from the [Upsun Console](https://console.upsun.com/). Navigate to your account settings and generate a new API token with appropriate permissions for your projects.
2. Configure your MCP client to connect to https://mcp.upsun.com/mcp
3. Start managing infrastructure through natural language

The Upsun MCP server works with all major AI development environments. Choose your preferred client below:

&nbsp;
<details>
<summary><b>Install in Cursor</b></summary>

Go to: `Settings` -> `Cursor Settings` -> `MCP` -> `Add new global MCP server`

Pasting the following configuration into your Cursor `~/.cursor/mcp.json` file is the recommended approach. You may also install in a specific project by creating `.cursor/mcp.json` in your project folder. See [Cursor MCP docs](https://docs.cursor.com/context/model-context-protocol) for more info.

#### Cursor Remote Server Connection

```json
{
  "mcpServers": {
    "upsun": {
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

</details>

<details>
<summary><b>Install in Claude Code</b></summary>

Run this command. See [Claude Code MCP docs](https://docs.anthropic.com/en/docs/claude-code/mcp) for more info.

#### Claude Code Remote Server Connection

```sh
claude mcp add --transport http upsun https://mcp.upsun.com/mcp --header "upsun-api-token: YOUR_API_TOKEN" --header "enable-write: false"
```

</details>

<details>
<summary><b>Install in Windsurf</b></summary>

Add this to your Windsurf MCP config file. See [Windsurf MCP docs](https://docs.windsurf.com/windsurf/cascade/mcp) for more info.

#### Windsurf Remote Server Connection

```json
{
  "mcpServers": {
    "upsun": {
      "serverUrl": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

</details>

<details>
<summary><b>Install in VS Code</b></summary>

Add this to your VS Code MCP config file. See [VS Code MCP docs](https://code.visualstudio.com/docs/copilot/chat/mcp-servers) for more info.

#### VS Code Remote Server Connection

```json
"mcp": {
  "servers": {
    "upsun": {
      "type": "http",
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

</details>

<details>
<summary>
<b>Install in Cline</b>
</summary>

You can easily configure the Upsun MCP server through Cline:

1. Open **Cline**.
2. Click the hamburger menu icon (☰) to enter the **MCP Servers** section.
3. Choose **Remote Servers** tab.
4. Click the **Edit Configuration** button.
5. Add upsun to `mcpServers`:

```json
{
  "mcpServers": {
    "upsun": {
      "url": "https://mcp.upsun.com/mcp",
      "type": "streamableHttp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

</details>

<details>
<summary><b>Install in Zed</b></summary>

Add this to your Zed `settings.json`. See [Zed Context Server docs](https://zed.dev/docs/assistant/context-servers) for more info.

```json
{
  "context_servers": {
    "Upsun": {
      "settings": {
        "url": "https://mcp.upsun.com/mcp",
        "headers": {
          "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
        }
      }
    }
  }
}
```

</details>

<details>
<summary><b>Install in Augment Code</b></summary>

To configure the Upsun MCP server in Augment Code:

### **Manual Configuration**

1. Press Cmd/Ctrl Shift P or go to the hamburger menu in the Augment panel
2. Select Edit Settings
3. Under Advanced, click Edit in settings.json
4. Add the server configuration to the `mcpServers` array in the `augment.advanced` object

```json
"augment.advanced": {
  "mcpServers": [
    {
      "name": "upsun",
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  ]
}
```

Once the MCP server is added, restart your editor. If you receive any errors, check the syntax to make sure closing brackets or commas are not missing.

</details>

<details>
<summary><b>Install in Roo Code</b></summary>

Add this to your Roo Code MCP configuration file. See [Roo Code MCP docs](https://docs.roocode.com/features/mcp/using-mcp-in-roo) for more info.

#### Roo Code Remote Server Connection

```json
{
  "mcpServers": {
    "upsun": {
      "type": "streamable-http",
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

</details>

<details>
<summary><b>Install in Gemini CLI</b></summary>

See [Gemini CLI Configuration](https://google-gemini.github.io/gemini-cli/docs/tools/mcp-server.html) for details.

1.  Open the Gemini CLI settings file. The location is `~/.gemini/settings.json` (where `~` is your home directory).
2.  Add the following to the `mcpServers` object in your `settings.json` file:

```json
{
  "mcpServers": {
    "upsun": {
      "httpUrl": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false",
        "Accept": "application/json, text/event-stream"
      }
    }
  }
}
```

If the `mcpServers` object does not exist, create it.

</details>

<details>
<summary><b>Install in Claude Desktop</b></summary>

#### Remote Server Connection

Open Claude Desktop and navigate to Settings > Connectors > Add Custom Connector. Enter the name as `Upsun` and the remote MCP server URL as `https://mcp.upsun.com/mcp`.

Add your API token in the headers configuration:

```json
{
  "upsun-api-token": "YOUR_API_TOKEN",
    "enable-write": "false"
}
```

</details>

<details>
<summary><b>Install in Opencode</b></summary>

Add this to your Opencode configuration file. See [Opencode MCP docs](https://opencode.ai/docs/mcp-servers) for more info.

#### Opencode Remote Server Connection

```json
"mcp": {
  "upsun": {
    "type": "remote",
    "url": "https://mcp.upsun.com/mcp",
    "headers": {
      "upsun-api-token": "YOUR_API_TOKEN",
    "enable-write": "false"
    },
    "enabled": true
  }
}
```

</details>

<details>
<summary><b>Install in JetBrains AI Assistant</b></summary>

See [JetBrains AI Assistant Documentation](https://www.jetbrains.com/help/ai-assistant/configure-an-mcp-server.html) for more details.

1. In JetBrains IDEs, go to `Settings` -> `Tools` -> `AI Assistant` -> `Model Context Protocol (MCP)`
2. Click `+ Add`.
3. Click on `Command` in the top-left corner of the dialog and select the As JSON option from the list
4. Add this configuration and click `OK`

```json
{
  "mcpServers": {
    "upsun": {
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

5. Click `Apply` to save changes.
6. The same way upsun could be added for JetBrains Junie in `Settings` -> `Tools` -> `Junie` -> `MCP Settings`

</details>

<details>

<summary><b>Install in Kiro</b></summary>

See [Kiro Model Context Protocol Documentation](https://kiro.dev/docs/mcp/configuration/) for details.

1. Navigate `Kiro` > `MCP Servers`
2. Add a new MCP server by clicking the `+ Add` button.
3. Paste the configuration given below:

```json
{
  "mcpServers": {
    "Upsun": {
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

4. Click `Save` to apply the changes.

</details>

<details>
<summary><b>Install in Trae</b></summary>

Use the Add manually feature and fill in the JSON configuration information for that MCP server.
For more details, visit the [Trae documentation](https://docs.trae.ai/ide/model-context-protocol?_lang=en).

#### Trae Remote Server Connection

```json
{
  "mcpServers": {
    "upsun": {
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

</details>

<details>
<summary><b>Install in Amazon Q Developer CLI</b></summary>

Add this to your Amazon Q Developer CLI configuration file. See [Amazon Q Developer CLI docs](https://docs.aws.amazon.com/amazonq/latest/qdeveloper-ug/command-line-mcp-configuration.html) for more details.

```json
{
  "mcpServers": {
    "upsun": {
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

</details>

<details>
<summary><b>Install in Warp</b></summary>

See [Warp Model Context Protocol Documentation](https://docs.warp.dev/knowledge-and-collaboration/mcp#adding-an-mcp-server) for details.

1. Navigate `Settings` > `AI` > `Manage MCP servers`.
2. Add a new MCP server by clicking the `+ Add` button.
3. Paste the configuration given below:

```json
{
  "Upsun": {
    "url": "https://mcp.upsun.com/mcp",
    "headers": {
      "upsun-api-token": "YOUR_API_TOKEN",
    "enable-write": "false"
    },
    "start_on_launch": true
  }
}
```

4. Click `Save` to apply the changes.

</details>

<details>

<summary><b>Install in Copilot Coding Agent</b></summary>

## Using Upsun MCP with Copilot Coding Agent

Add the following configuration to the `mcp` section of your Copilot Coding Agent configuration file Repository->Settings->Copilot->Coding agent->MCP configuration:

```json
{
  "mcpServers": {
    "upsun": {
      "type": "http",
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

For more information, see the [official GitHub documentation](https://docs.github.com/en/enterprise-cloud@latest/copilot/how-tos/agents/copilot-coding-agent/extending-copilot-coding-agent-with-mcp).

</details>

<details>
<summary><b>Install in LM Studio</b></summary>

See [LM Studio MCP Support](https://lmstudio.ai/blog/lmstudio-v0.3.17) for more information.

#### Manual set-up:

1. Navigate to `Program` (right side) > `Install` > `Edit mcp.json`.
2. Paste the configuration given below:

```json
{
  "mcpServers": {
    "Upsun": {
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

3. Click `Save` to apply the changes.
4. Toggle the MCP server on/off from the right hand side, under `Program`, or by clicking the plug icon at the bottom of the chat box.

</details>

<details>
<summary><b>Install in Visual Studio 2022</b></summary>

You can configure the Upsun MCP server in Visual Studio 2022 by following the [Visual Studio MCP Servers documentation](https://learn.microsoft.com/visualstudio/ide/mcp-servers?view=vs-2022).

Add this to your Visual Studio MCP config file (see the [Visual Studio docs](https://learn.microsoft.com/visualstudio/ide/mcp-servers?view=vs-2022) for details):

```json
{
  "inputs": [],
  "servers": {
    "upsun": {
      "type": "http",
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

For more information and troubleshooting, refer to the [Visual Studio MCP Servers documentation](https://learn.microsoft.com/visualstudio/ide/mcp-servers?view=vs-2022).

</details>

<details>
<summary><b>Install in Crush</b></summary>

Add this to your Crush configuration file. See [Crush MCP docs](https://github.com/charmbracelet/crush#mcps) for more info.

#### Crush Remote Server Connection (HTTP)

```json
{
  "$schema": "https://charm.land/crush.json",
  "mcp": {
    "upsun": {
      "type": "http",
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

</details>

<details>
<summary><b>Install in BoltAI</b></summary>

Open the "Settings" page of the app, navigate to "Plugins," and configure the Upsun MCP server:

```json
{
  "mcpServers": {
    "upsun": {
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

More information is available on [BoltAI's Documentation site](https://docs.boltai.com/docs/plugins/mcp-servers). For BoltAI on iOS, [see this guide](https://docs.boltai.com/docs/boltai-mobile/mcp-servers).

</details>

<details>
<summary><b>Install in Rovo Dev CLI</b></summary>

Edit your Rovo Dev CLI MCP config by running the command below -

```bash
acli rovodev mcp
```

Example config -

#### Remote Server Connection

```json
{
  "mcpServers": {
    "upsun": {
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

</details>

<details>
<summary><b>Install in Zencoder</b></summary>

To configure the Upsun MCP server in Zencoder, follow these steps:

1. Go to the Zencoder menu (...)
2. From the dropdown menu, select Agent tools
3. Click on the Add custom MCP
4. Add the name and server configuration from below, and make sure to hit the Install button

```json
{
  "url": "https://mcp.upsun.com/mcp",
  "headers": {
    "upsun-api-token": "YOUR_API_TOKEN",
    "enable-write": "false"
  }
}
```

Once the MCP server is added, you can easily continue using it.

</details>

<details>
<summary><b>Install in Qodo Gen</b></summary>

See [Qodo Gen docs](https://docs.qodo.ai/qodo-documentation/qodo-gen/qodo-gen-chat/agentic-mode/agentic-tools-mcps) for more details.

1. Open Qodo Gen chat panel in VSCode or IntelliJ.
2. Click Connect more tools.
3. Click + Add new MCP.
4. Add the following configuration:

#### Qodo Gen Remote Server Connection

```json
{
  "mcpServers": {
    "upsun": {
      "url": "https://mcp.upsun.com/mcp",
      "headers": {
        "upsun-api-token": "YOUR_API_TOKEN",
        "enable-write": "false"
      }
    }
  }
}
```

</details>

<details>
<summary><b>Install in Perplexity Desktop</b></summary>

See [Local and Remote MCPs for Perplexity](https://www.perplexity.ai/help-center/en/articles/11502712-local-and-remote-mcps-for-perplexity) for more information.

1. Navigate `Perplexity` > `Settings`
2. Select `Connectors`.
3. Click `Add Connector`.
4. Select `Advanced`.
5. Enter Server Name: `Upsun`
6. Paste the following JSON in the text area:

```json
{
  "url": "https://mcp.upsun.com/mcp",
  "headers": {
    "upsun-api-token": "YOUR_API_TOKEN",
    "enable-write": "false"
  }
}
```

7. Click `Save`.
</details>

## Local Development Setup

**Note**: This section is only needed if you want to develop, customize, or contribute to the MCP server. Most users should use the hosted version at https://mcp.upsun.com/mcp.

### Prerequisites for Development

- Node.js 22.15+ required
- TypeScript support

### Installation

```bash
# Clone the repository
git clone <repository-url>
cd upsun-mcp-server/upsun-mcp

# Install dependencies
npm install

# Build the project
npm run build
```

### Local Development Environment

Copy the template and fill in your values (`.env` is gitignored):

```bash
cd upsun-mcp
cp .env.example .env
```

Then edit `upsun-mcp/.env`:

```env
# Optional: Server configuration
PORT=3000

# Optional: Logging
LOG_LEVEL=INFO
NODE_ENV=production
```

### Running Locally

#### Streamable HTTP Server

```bash
npm run build && npm run run

# Or specify port
PORT=4000 npm run build && npm run run
```

#### Local MCP Client Configuration

Point your MCP client at the local server, passing your API token in the
`upsun-api-token` header:

```bash
claude mcp add --transport http upsun-local http://localhost:3000/mcp --header "upsun-api-token: YOUR_API_TOKEN"
```

### Development Scripts

```bash
# Build the project
npm run build

# Run tests
npm test

# Watch mode for development
npm run watch

# Linting and formatting
npm run lint
npm run lint:fix
npm run prettier
npm run prettier:check

# Coverage reports
npm run test:coverage
npm run coverage:check
```

### Testing

```bash
# Run all tests
npm test

# Run with coverage
npm run test:coverage

# Watch mode for development
npm run test:watch

# CI mode
npm run test:ci

# Integration tests: build, then run the server against a mock Upsun API
npm run test:integration

# The same, with the server's coverage in coverage-integration/
npm run test:integration:coverage
```

The integration tests (`upsun-mcp/test/integration/`) start `build/index.js`
with `API_URL` and `OAUTH_URL` pointing at a mock in
`test/integration/helpers/mockApi.ts`. The mock serves a JWKS and signs ES256
tokens, so the server verifies them as in production. It also mocks the write
endpoints, the Observability logs API, and the `api_token` grant for the
`upsun-api-token` header. For the Blackfire profile tools, the server gets
`BLACKFIRE_URL` pointing at the mock (the signature endpoint) and
`BLACKFIRE_PROFILE_ALLOW_INSECURE_TARGETS=true`, so that it can profile a route
of the mock on `http://127.0.0.1`. Never set that variable in production: it
lets the tools reach http and private addresses. They run in CI on every
pull request. Set `MCP_INTEGRATION_LOG_LEVEL=DEBUG` to print the server's logs.

### End-to-end tests

The end-to-end suite calls every read tool of a deployed server with real Upsun data. A person runs it on their
machine; the access token comes from the Upsun CLI and is never printed.

| Target | Server | Token from | Install the CLI |
| --- | --- | --- | --- |
| `staging` (default) | `https://mcp.upsun.plat.farm` | `upsunstg auth:token` | `upsun config:install https://assets.upsun.com/cli/config-stg.yaml` |
| `production` | `https://mcp.upsun.com` | `upsun auth:token` | [Upsun CLI](https://github.com/upsun/cli#install) |

The suite reads a fixture project: a deployed environment of an organization, with a primary route, at least one
complete push activity, one backup, and the basic auth that `npm run test:e2e:setup` sets. The cases that need these
values fail when the suite cannot read them. The basic auth cases check that no tool sends its password. The fixture
app is in `upsun-mcp/test/e2e/fixture-app/`. The script sets the basic auth with `environment:http-access`; its
credential must match `FIXTURE_BASIC_AUTH` in `test/shared/readTools.ts`.

Some values are optional: certificates, domains, and the Observability values (a service, a transaction, a profile, and a
continuous profiling app). When the project has none (an empty list), the suite skips the cases that need it and
gives the reason. When the tool that gives a value fails or returns a malformed result, the cases that need the value
fail, optional or not. A skipped case did not check its tool: read the list of skipped cases after each run. The fixture app
names its Blackfire transaction `mcp-e2e-fixture`, but the script sends it no traffic: the transaction exists only
after requests to the fixture route, and a profile only after a `create-blackfire-profile` call. The production
fixture has the custom domain `mcp-e2e-fixture.plat.farm`, so `get-domain` runs there. The script creates the fixture
on the `MCP_E2E_TARGET` target, with the CLI of that target. It finds the `mcp-e2e-fixture` project of the
organization, or creates it when it is gone, then deploys the fixture app to it. Run it again after a change to the
app: it overwrites the code of the same project. On staging, use your own organization: staging accounts are reset
every week, and the script creates the project again. On production, the organization is `upsun-internal` by
default, and the script stops when the project does not exist. To create the production fixture again, run
`upsun project:create --org upsun-internal --region eu-5.platform.sh --title mcp-e2e-fixture --default-branch main --no-set-remote`,
then the script. To give it its domain again, run
`upsun project:curl -p <project-id> domains --json '{"name": "mcp-e2e-fixture.plat.farm", "bypass_subdomain_protection": true}'`,
point the `mcp-e2e-fixture` record of `plat.farm` (in `platformsh/dns/aws-production`) at the new project, and ask
an SRE to clear the `banned_domains` of the project, so that it gets a certificate:

```bash
cd upsun-mcp
upsunstg login
# Organization name or ID; a region from `upsunstg api:curl /regions` when the project must be created.
MCP_E2E_ORGANIZATION=<org> MCP_E2E_REGION=<region> npm run test:e2e:setup
upsun login
MCP_E2E_TARGET=production npm run test:e2e:setup
```

The last line of the output is the `export MCP_E2E_PROJECT=...` line to run. Then run the suite:

```bash
MCP_E2E_PROJECT=<project-id> npm run test:e2e
MCP_E2E_TARGET=production MCP_E2E_PROJECT=<project-id> npm run test:e2e
```

The suite calls no write tool, except in the `create-project` test, which is off by default. This test creates a real
project in the organization and region of the fixture, waits until it is active (1 to 2 minutes), checks that there is
only one, and deletes it. It runs on staging only:

```bash
MCP_E2E_CREATE_PROJECT=1 MCP_E2E_PROJECT=<project-id> npm run test:e2e -- create-project
```

If the test stops before the end, delete the project named `mcp-e2e-create-<timestamp>`.

| Variable | Default | Use |
| --- | --- | --- |
| `MCP_E2E_PROJECT` | required | Fixture project ID |
| `MCP_E2E_ENVIRONMENT` | `main` | Fixture environment |
| `MCP_E2E_TARGET` | `staging` | `staging` or `production`: sets the defaults below |
| `MCP_E2E_URL` | from the target | Server URL, without `/mcp` |
| `MCP_E2E_AUTH_URL` | from the target | Expected authorization server |
| `MCP_E2E_CLI` | from the target | CLI that prints the token and that `test:e2e:setup` uses. The setup stops when this CLI is not on the target. |
| `MCP_E2E_SKIP_OBSERVABILITY` | unset | `1` skips the log, Observability and profiling tools. Set it on staging, where the Observability and profiling endpoints fail. |
| `MCP_E2E_CREATE_PROJECT` | unset | `1` runs the `create-project` test, which creates and deletes a real project. Staging only. |

The end-to-end and integration suites run the same read-tool cases: to cover a new read tool or a fixed bug, add a
row to `CASES` in `test/shared/readTools.ts`. Both suites fail while a tool of `tools/list` has no row. The mock
seed data must then give the values that the row needs.

### Debugging

The server includes comprehensive logging. Set the log level:

```env
LOG_LEVEL=DEBUG  # DEBUG, INFO, WARN, ERROR, NONE
```

With `NODE_ENV=production`, each log line is a JSON object (`level`, `time`, `component`, `msg`, `args`, `err`), and
Upsun Logs reads its severity. With any other value, the lines are colored text for a terminal.

On Upsun, `upsun-mcp/.environment` sets `NODE_ENV=production` at runtime, with `LOG_LEVEL=INFO` on production and
`LOG_LEVEL=DEBUG` on the other environments. To change the level of one environment, set the `env:LOG_LEVEL` variable on it
with `--inheritable false`; by default, its child environments get the value too. DEBUG lines name projects, environments and hosts.

### Error Monitoring

The server sends unexpected errors to Sentry when `SENTRY_DSN` is set. Without it, Sentry stays off.

- Sentry gets errors only: no traces, logs, profiles or release-health sessions. OpenTelemetry keeps the traces.
- Outgoing requests get no `sentry-trace` or `baggage` header.
- An input error that the caller can fix (`ClientError`), an Upsun API 4xx, an API key that Upsun Auth refuses and a
  client that closes the connection during its request do not go to Sentry.
- The Upsun SDK gives the same error, with no status, for a refused API key and for an Auth error (429 or 5xx) on the
  key exchange. So an Auth outage for API-key users shows only in the logs, not in Sentry.
- On SIGTERM or SIGINT, the server sends the queued Sentry events (2 s limit) before it exits.
- Sentry gets no tool arguments, request or response bodies, Upsun API error bodies, cookies, user data, tokens or
  breadcrumbs. It also gets no text that a JSON parse error quotes from a response that is not JSON. An error message
  can name a project, an environment or the origin (scheme, host and port) of a profiled URL.
- The Sentry environment is `SENTRY_ENVIRONMENT`, else Upsun's `PLATFORM_ENVIRONMENT_TYPE`, else `development`.
- Sentry hooks Express as it loads, so `src/index.ts` and `src/instrument.ts` must not import Express or the gateway.

## Architecture

### Core Components

- **`McpAdapter`**: Main adapter interface for MCP integration
- **`UpsunMcpServer`**: Primary server implementation
- **`GatewayServer`**: Stateless Streamable HTTP transport handler

### Command Modules

Each feature area is organized into command modules:
- `src/command/project.ts` - Project management
- `src/command/environment.ts` - Environment operations
- `src/command/organization.ts` - Organization management
- `src/command/activity.ts` - Activity monitoring
- `src/command/ssh.ts` - SSH key management
- `src/command/domain.ts` - Domain configuration
- `src/command/route.ts` - Route management
- `src/command/certificate.ts` - SSL certificate handling
- `src/command/backup.ts` - Backup operations

## API Reference

### Tool Parameters

Most tools accept standard Upsun identifiers:
- `organization_id`: Organization UUID
- `project_id`: Project ID
- `environment_id`: Environment ID
- `activity_id`: Activity/deployment ID

### Response Format

All tools return JSON responses with consistent structure:

```json
{
  "success": true,
  "data": {
    // Resource data
  }
}
```

## Troubleshooting

### Common Issues

1. **Authentication Failed**: Verify your API token is valid and has sufficient permissions
2. **Write Operations Disabled**: Check your `enable-write` header is set to `true`
3. **Connection Timeout**: Ensure network connectivity to Upsun APIs
4. **Resource Not Found**: Verify organization, project, and environment IDs

### Debugging the Hosted Service

For issues with the hosted MCP server:

1. **Check API token validity**: Verify your token is correctly set and hasn't expired
2. **Review MCP client logs**: Check your MCP client's logs for connection errors
3. **Test with minimal scope**: Start with read-only operations before enabling write permissions
4. **Check network connectivity**: Ensure you can reach https://mcp.upsun.com/mcp

For local development debugging:

```bash
LOG_LEVEL=DEBUG npm run dev
```

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make changes with tests
4. Run linting and tests: `npm run lint && npm test`
5. Submit a pull request

Releases are described in [RELEASING.md](./RELEASING.md).

### Code Style

- TypeScript with strict mode
- ESLint configuration provided
- Prettier for code formatting
- Comprehensive test coverage required

## Support

- **Hosted MCP Server**: https://mcp.upsun.com/mcp
- [Upsun Documentation](https://docs.upsun.com/)
- [API Token Setup Guide](https://docs.upsun.com/administration/cli/api-tokens.html#2-create-an-api-token)
- [Model Context Protocol Specification](https://modelcontextprotocol.io/)

---

**⚠️ Beta Software Disclaimer**: This is beta software. Test thoroughly before using in production environments. Write operations can permanently modify or delete cloud resources.
