# Engine logos (optional)

By default Nest identifies each database engine with its own monogram badge
(**PG** = PostgreSQL, **MY** = MySQL / MariaDB, **SL** = SQLite).

To show the engines' official logos instead, put image files in this folder named:

| Engine | File name |
| --- | --- |
| PostgreSQL | `postgres.svg` or `postgres.png` |
| MySQL / MariaDB | `mysql.svg` or `mysql.png` |
| SQLite | `sqlite.svg` or `sqlite.png` |

Then restart `npm run dev` (or rebuild with `npm run build:app`). Engines without a file keep the badge.

Get the images from each project's official website and follow its trademark / brand guidelines
before distributing the app (MySQL is a trademark of Oracle; PostgreSQL and SQLite publish their
own usage rules). Square images look best — they are shown at 14–22 px.
