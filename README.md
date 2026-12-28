# Desky

Desky is a desktop browser and local host for personal web apps. Add a project once, open it from the library, and run it on this computer.

## Run Desky

```sh
npm ci
npm start
```

On macOS, `npm run pack` builds Desky.app under `dist/`.

## Add an app

- **Host a static site.** Choose a folder with an `index.html`, such as the build output of a frontend project. Desky serves it on a stable loopback port.
- **Run a start command.** Choose the project folder and provide its command and local address. For example, use `npm run dev -- --port 5173 --strictPort` with `http://localhost:5173`. Desky passes `HOST` and `PORT` to the process. Install the project's dependencies first. Use the Logs panel to see the command's output.
- **Open an existing local address.** Save the address of an app started elsewhere. Open it from the same library.

Open an app from the library to start it and load it in Desky. Hosted apps keep running while you switch projects. You can stop them from their app page. Quitting Desky stops the processes it manages.

## Set up a project for Desky

An agent can add a `desky.json` to any project. Desky reads it when you choose the project folder. For a built frontend:

```json
{
  "name": "Reading list",
  "root": "dist"
}
```

For an app with a start command:

```json
{
  "name": "Reading list",
  "command": "npm run dev -- --port 5173 --strictPort",
  "url": "http://localhost:5173"
}
```

The app uses ordinary HTML, CSS, and JavaScript. An existing application can keep its own framework and backend. The Scratchpad sample in the library shows a plain HTML app with browser storage.
