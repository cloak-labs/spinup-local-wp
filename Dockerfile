ARG PHP_VERSION=8.4
FROM php:${PHP_VERSION}-fpm-bookworm

# Install OS deps (runtime + build)
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        ghostscript \
        ca-certificates \
        curl \
        git unzip \
        less \
        mariadb-client \
        \
        # imagick runtime + headers
        imagemagick \
        libmagickwand-dev \
        \
        # php extensions deps
        libfreetype6-dev \
        libjpeg62-turbo-dev \
        libpng-dev \
        libzip-dev \
    ; \
    rm -rf /var/lib/apt/lists/*

# Prefer IPv4 over IPv6 for dual-stack hostnames (fixes Xdebug choosing AAAA like host.docker.internal first)
# Docker Desktop exposes host.docker.internal as both A and AAAA, but containers often lack IPv6 routes.
RUN set -eux; \
    echo 'precedence ::ffff:0:0/96  100' >> /etc/gai.conf

# Entry-point wrapper: resolve host.docker.internal to IPv4 (gethostbyname) and feed Xdebug a numeric client_host via XDEBUG_CONFIG.
COPY docker-entrypoint.sh /usr/local/bin/cloakwp-local-entrypoint
RUN set -eux; \
    chmod +x /usr/local/bin/cloakwp-local-entrypoint

ENTRYPOINT ["cloakwp-local-entrypoint"]
CMD ["php-fpm"]

# Install PHP extensions required for WordPress
RUN set -eux; \
    docker-php-ext-configure gd --with-freetype --with-jpeg; \
    docker-php-ext-install -j"$(nproc)" \
        bcmath \
        exif \
        gd \
        mysqli \
        pdo \
        pdo_mysql \
        zip \
    ; \
    pecl install imagick; \
    docker-php-ext-enable imagick

# Set recommended PHP.ini settings for opcache
RUN set -eux; \
    docker-php-ext-enable opcache; \
    { \
        echo 'opcache.memory_consumption=128'; \
        echo 'opcache.interned_strings_buffer=8'; \
        echo 'opcache.max_accelerated_files=4000'; \
        echo 'opcache.revalidate_freq=2'; \
        echo 'opcache.fast_shutdown=1'; \
    } > /usr/local/etc/php/conf.d/opcache-recommended.ini

# Configure error handling and logging
RUN set -eux; \
    { \
        echo 'error_reporting = E_ERROR | E_WARNING | E_PARSE | E_CORE_ERROR | E_CORE_WARNING | E_COMPILE_ERROR | E_COMPILE_WARNING | E_RECOVERABLE_ERROR'; \
        echo 'display_errors = Off'; \
        echo 'display_startup_errors = Off'; \
        echo 'log_errors = On'; \
        echo 'error_log = /dev/stderr'; \
        echo 'log_errors_max_len = 1024'; \
        echo 'ignore_repeated_errors = On'; \
        echo 'ignore_repeated_source = Off'; \
        echo 'html_errors = Off'; \
    } > /usr/local/etc/php/conf.d/error-logging.ini

# Install and configure Xdebug
RUN set -eux; \
    pecl install xdebug; \
    docker-php-ext-enable xdebug

# Set up volume for WordPress files
VOLUME /var/www/html

# Install WP-CLI
RUN set -eux; \
    curl -fsSL -o /usr/local/bin/wp https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar; \
    chmod +x /usr/local/bin/wp; \
    mkdir -p /var/www/.wp-cli/cache; \
    chown -R www-data:www-data /var/www/.wp-cli

# Keep the Composer platform identical to the PHP workers.
COPY --from=composer:2 /usr/bin/composer /usr/local/bin/composer

# The Mailpit binary also provides a sendmail-compatible SMTP client.
COPY --from=axllent/mailpit:v1.35.1 /mailpit /usr/local/bin/mailpit
RUN echo 'sendmail_path="/usr/local/bin/mailpit sendmail -S mailhog:1025 -t -i"' > /usr/local/etc/php/conf.d/mailpit.ini
