FROM eclipse-temurin:25-jdk-alpine@sha256:22edbb1021420ae6e248519d1af07577742314d67d4c60fcbb2e285b7e47fa78 AS dependencies
WORKDIR /build
COPY .mvn .mvn
COPY --chmod=755 mvnw .
COPY pom.xml .
RUN ./mvnw -B -ntp test-compile

FROM dependencies AS build
COPY src src
# Run the provider test at build time and cache Surefire for offline integration tests.
RUN ./mvnw -B -ntp -Dtest=DemoChatProviderTest package

FROM build AS test
CMD ["./mvnw", "-B", "-ntp", "-o", "test"]

FROM eclipse-temurin:25-jre-alpine@sha256:69c2a26e9894016e274c880fa542956d005b3755f84db765145185e87405bd89 AS runtime
RUN apk upgrade --no-cache
WORKDIR /app
COPY --from=build /build/target/api.jar .
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "api.jar"]
