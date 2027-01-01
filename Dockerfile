FROM node:22-alpine AS frontend
WORKDIR /build/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY assets/fonts ../assets/fonts
COPY frontend/ ./
RUN npm run build

FROM php:8.2-apache
RUN apt-get update \
    && apt-get install -y --no-install-recommends libsqlite3-dev libonig-dev zip \
    && rm -rf /var/lib/apt/lists/* \
    && docker-php-ext-install pdo_mysql pdo_sqlite mbstring \
    && a2enmod rewrite headers

WORKDIR /var/www/html

COPY index.php api.php admin.php install.php cleanup.php sw.js LICENSE README.md schema.sql schema.sqlite.sql .htaccess ./
COPY app ./app
COPY lib ./lib
COPY assets ./assets
COPY uploads/.htaccess ./uploads/.htaccess
COPY docker/init.php /usr/local/lib/mastur/init.php
COPY docker/entrypoint.sh /usr/local/bin/mastur-entrypoint.sh
COPY docker/php.ini /usr/local/etc/php/conf.d/mastur.ini
COPY docker/apache.conf /etc/apache2/conf-available/mastur.conf
COPY --from=frontend /build/assets/dist ./assets/dist

RUN cd /var/www/html \
    && zip -r -q mastur-release.zip \
        index.php api.php admin.php install.php cleanup.php sw.js \
        LICENSE README.md app lib assets schema.sql schema.sqlite.sql uploads/.htaccess .htaccess \
        -x "*.DS_Store" "*__MACOSX*" "*.map" "assets/fonts/*" \
    && chmod +x /usr/local/bin/mastur-entrypoint.sh \
    && a2enconf mastur \
    && mkdir -p /var/www/html/uploads /var/www/html/data /var/lib/mastur/data \
    && find /var/www/html -type d -exec chmod 755 {} + \
    && find /var/www/html -type f -exec chmod 644 {} + \
    && chown -R www-data:www-data /var/www/html/uploads /var/www/html/data \
    && chmod 775 /var/www/html/uploads /var/www/html/data \
    && chown -R root:www-data /var/lib/mastur

EXPOSE 80

ENTRYPOINT ["mastur-entrypoint.sh"]
CMD ["apache2-foreground"]
