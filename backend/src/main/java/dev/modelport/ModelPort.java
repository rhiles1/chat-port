package dev.modelport;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class ModelPort {
    @Bean
    ChatProvider chatProvider(@Value("${modelport.model:demo}") String model, ChatOrigin origin) {
        if (origin.hosted() && !"demo".equals(model)) {
            throw new IllegalArgumentException("Hosted ModelPort requires the demo provider.");
        }
        return switch (model) {
            case "demo" -> new DemoChatProvider();
            case OllamaChatProvider.MODEL -> new OllamaChatProvider();
            default -> throw new IllegalArgumentException("Unsupported ModelPort model");
        };
    }

    public static void main(String[] args) {
        SpringApplication.run(ModelPort.class, args);
    }
}
