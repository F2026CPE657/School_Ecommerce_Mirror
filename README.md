# E-commerce Website
[STUB 'ABOUT' SECTION]

# Get Started
## Setup Instructions
https://docs.google.com/document/d/1cw_2nKiuHOT51zaknnZM-ZYrbfFHaE__x9PJRyJQZS8/edit?usp=sharing

## Test the Database by using these Commands
`PGPASSWORD=devpassword psql -h postgres -U devuser -d devdb -c "\dt"`

`PGPASSWORD=devpassword psql -h postgres -U devuser -d devdb -c`

`SELECT * FROM users;`

# Initialization
The initial automatic setup has three main parts. 

The first is the automatic setup of the VS Code extensions, which should be seen on the left upon opening the dev container. If you add any extensions, they will not be shared unless added to the dev container file. This can be done by right-clicking an extension and clicking `add to devcontainer.json`.

The second is the dev container workspace. It installs psql (in order to communicate with the database) and runs an `npm install` to install the dependencies in package.json. This will update the package-lock.json and may cause diffs. This is useful so we be know when dependencies have changed in case that causes breaks. There is also a devcontainer-lock.json for the same reason.

The third is the Database. The initialization script keeps running, but now it waits for the database container to spin up before continuing. Once the container is up, `initdb.sql` is run against the database initializing it.

Current Automation Flow:
1. Start spin up on dev container
2. Start spin up on postgres container
3. Wait for default installs to finish 
4. Install psql on dev container
5. Install project dependencies (npm)
6. Wait for postgres container to finish spinning up
7. Initialize database

# Known TODOs
1. Add scripts to package.json to interact with the database (bring up, down, set, and reset)
2. Make a main script (src and test folders)